package series

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"strings"
	"unicode/utf16"
)

// A minimal reader for Excel 97-2003 (.xls: an OLE2 compound file holding a BIFF8 "Workbook" stream). It reads one
// worksheet by name and returns its cells (numbers and text; a formula gives its stored result). It exists for the
// Shiller data file, which is only published as .xls; the repo's excelize dependency reads .xlsx only. It is not a
// general spreadsheet library: no mini-stream workbooks (anything under 4 KB), no dates (they are plain numbers in
// this file), no rich text beyond skipping it.

// xlsCell is one cell: a number, or text.
type xlsCell struct {
	Num   float64
	Str   string
	IsNum bool
	IsStr bool
}

// xlsSheet is a worksheet: rows of cells, indexed [row][col]; missing cells are the zero value.
type xlsSheet [][]xlsCell

const (
	oleFreeSect = 0xFFFFFFFF
	oleEndChain = 0xFFFFFFFE
)

var oleMagic = []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}

// readWorkbookStream pulls the "Workbook" (or older "Book") stream out of an OLE2 compound file.
func readWorkbookStream(b []byte) ([]byte, error) {
	if len(b) < 512 || string(b[:8]) != string(oleMagic) {
		return nil, errors.New("xls: not an OLE2 compound file")
	}
	le := binary.LittleEndian
	shift := int(le.Uint16(b[0x1E:]))
	if shift != 9 && shift != 12 {
		return nil, fmt.Errorf("xls: unsupported sector size 2^%d", shift)
	}
	ssz := 1 << shift
	sector := func(n uint32) ([]byte, error) {
		off := (int(n) + 1) * ssz
		if off < 0 || off+ssz > len(b) {
			return nil, fmt.Errorf("xls: sector %d outside the file", n)
		}
		return b[off : off+ssz], nil
	}
	nFAT := int(le.Uint32(b[0x2C:]))
	dirStart := le.Uint32(b[0x30:])
	cutoff := le.Uint32(b[0x38:])
	difStart := le.Uint32(b[0x44:])
	nDIF := int(le.Uint32(b[0x48:]))

	// FAT sector list: 109 entries in the header, then DIFAT sectors.
	var fatSecs []uint32
	for i := 0; i < 109 && len(fatSecs) < nFAT; i++ {
		fatSecs = append(fatSecs, le.Uint32(b[0x4C+4*i:]))
	}
	d := difStart
	for i := 0; i < nDIF && d != oleEndChain && d != oleFreeSect && len(fatSecs) < nFAT; i++ {
		s, err := sector(d)
		if err != nil {
			return nil, err
		}
		for j := 0; j < ssz/4-1 && len(fatSecs) < nFAT; j++ {
			fatSecs = append(fatSecs, le.Uint32(s[4*j:]))
		}
		d = le.Uint32(s[ssz-4:])
	}
	var fat []uint32
	for _, fs := range fatSecs {
		s, err := sector(fs)
		if err != nil {
			return nil, err
		}
		for j := 0; j < ssz/4; j++ {
			fat = append(fat, le.Uint32(s[4*j:]))
		}
	}
	chain := func(start uint32, size int) ([]byte, error) {
		var out []byte
		n := start
		for hops := 0; n != oleEndChain; hops++ {
			if hops > len(fat)+1 || int(n) >= len(fat) {
				return nil, errors.New("xls: broken sector chain")
			}
			s, err := sector(n)
			if err != nil {
				return nil, err
			}
			out = append(out, s...)
			n = fat[n]
		}
		if size >= 0 && size <= len(out) {
			out = out[:size]
		}
		return out, nil
	}
	dir, err := chain(dirStart, -1)
	if err != nil {
		return nil, err
	}
	for off := 0; off+128 <= len(dir); off += 128 {
		e := dir[off : off+128]
		nlen := int(le.Uint16(e[0x40:]))
		if nlen < 2 || nlen > 64 || e[0x42] != 2 { // 2 = stream
			continue
		}
		u := make([]uint16, 0, nlen/2)
		for i := 0; i+1 < nlen-1; i += 2 {
			u = append(u, le.Uint16(e[i:]))
		}
		name := string(utf16.Decode(u))
		if name != "Workbook" && name != "Book" {
			continue
		}
		size := int(le.Uint32(e[0x78:]))
		if uint32(size) < cutoff {
			return nil, errors.New("xls: workbook stream is in the mini stream (not supported)")
		}
		return chain(le.Uint32(e[0x74:]), size)
	}
	return nil, errors.New("xls: no Workbook stream")
}

type biffRec struct {
	id   uint16
	data []byte
}

// biffRecords splits a stream into records starting at pos; it stops after the EOF record (0x000A) of the substream
// when stopAtEOF is set.
func biffNext(s []byte, pos int) (biffRec, int, bool) {
	if pos+4 > len(s) {
		return biffRec{}, pos, false
	}
	id := binary.LittleEndian.Uint16(s[pos:])
	n := int(binary.LittleEndian.Uint16(s[pos+2:]))
	if pos+4+n > len(s) {
		return biffRec{}, pos, false
	}
	return biffRec{id, s[pos+4 : pos+4+n]}, pos + 4 + n, true
}

// sstReader reads the shared-string table, whose strings can run across CONTINUE records (each continuation of a
// string's characters starts with a fresh "compressed or not" flag byte).
type sstReader struct {
	segs [][]byte
	si   int
	pos  int
}

func (r *sstReader) need(n int) ([]byte, bool) {
	for r.si < len(r.segs) && r.pos >= len(r.segs[r.si]) {
		r.si++
		r.pos = 0
	}
	if r.si >= len(r.segs) || r.pos+n > len(r.segs[r.si]) {
		return nil, false
	}
	b := r.segs[r.si][r.pos : r.pos+n]
	r.pos += n
	return b, true
}

func (r *sstReader) chars(n int, wide bool) (string, bool) {
	var sb strings.Builder
	for n > 0 {
		if r.si >= len(r.segs) {
			return "", false
		}
		if r.pos >= len(r.segs[r.si]) { // string continues in the next record, which starts with a flag byte
			r.si++
			r.pos = 0
			f, ok := r.need(1)
			if !ok {
				return "", false
			}
			wide = f[0]&1 == 1
		}
		seg := r.segs[r.si]
		per := 1
		if wide {
			per = 2
		}
		take := (len(seg) - r.pos) / per
		if take > n {
			take = n
		}
		if take == 0 {
			return "", false
		}
		raw := seg[r.pos : r.pos+take*per]
		r.pos += take * per
		if wide {
			u := make([]uint16, take)
			for i := range u {
				u[i] = binary.LittleEndian.Uint16(raw[2*i:])
			}
			sb.WriteString(string(utf16.Decode(u)))
		} else {
			for _, c := range raw {
				sb.WriteRune(rune(c)) // Latin-1 range; good enough for headings
			}
		}
		n -= take
	}
	return sb.String(), true
}

func (r *sstReader) skip(n int) {
	for n > 0 && r.si < len(r.segs) {
		left := len(r.segs[r.si]) - r.pos
		if left <= 0 {
			r.si++
			r.pos = 0
			continue
		}
		if left > n {
			left = n
		}
		r.pos += left
		n -= left
	}
}

func parseSST(segs [][]byte) ([]string, error) {
	r := &sstReader{segs: segs}
	h, ok := r.need(8)
	if !ok {
		return nil, errors.New("xls: short SST")
	}
	unique := int(binary.LittleEndian.Uint32(h[4:]))
	out := make([]string, 0, unique)
	for i := 0; i < unique; i++ {
		hd, ok := r.need(3)
		if !ok {
			return nil, errors.New("xls: truncated string table")
		}
		cch := int(binary.LittleEndian.Uint16(hd))
		flags := hd[2]
		runs, ext := 0, 0
		if flags&8 != 0 {
			b, ok := r.need(2)
			if !ok {
				return nil, errors.New("xls: truncated string table")
			}
			runs = int(binary.LittleEndian.Uint16(b))
		}
		if flags&4 != 0 {
			b, ok := r.need(4)
			if !ok {
				return nil, errors.New("xls: truncated string table")
			}
			ext = int(binary.LittleEndian.Uint32(b))
		}
		s, ok := r.chars(cch, flags&1 == 1)
		if !ok {
			return nil, errors.New("xls: truncated string table")
		}
		r.skip(runs*4 + ext)
		out = append(out, s)
	}
	return out, nil
}

// rkValue decodes an RK number.
func rkValue(rk uint32) float64 {
	var v float64
	if rk&2 != 0 {
		v = float64(int32(rk) >> 2)
	} else {
		v = math.Float64frombits(uint64(rk&0xFFFFFFFC) << 32)
	}
	if rk&1 != 0 {
		v /= 100
	}
	return v
}

// readXLSSheet returns the named worksheet of an .xls file.
func readXLSSheet(file []byte, sheetName string) (xlsSheet, error) {
	wb, err := readWorkbookStream(file)
	if err != nil {
		return nil, err
	}
	var segs [][]byte
	inSST := false
	var sst []string
	sheetPos := -1
	pos := 0
	depth := 0
	flushSST := func() error {
		if inSST {
			inSST = false
			s, err := parseSST(segs)
			if err != nil {
				return err
			}
			sst = s
		}
		return nil
	}
	for {
		rec, next, ok := biffNext(wb, pos)
		if !ok {
			break
		}
		pos = next
		if rec.id == 0x003C && inSST { // CONTINUE
			segs = append(segs, rec.data)
			continue
		}
		if err := flushSST(); err != nil {
			return nil, err
		}
		switch rec.id {
		case 0x0809: // BOF
			depth++
		case 0x000A: // EOF
			depth--
		case 0x0085: // BOUNDSHEET
			if len(rec.data) < 8 {
				continue
			}
			cch := int(rec.data[6])
			wide := rec.data[7]&1 == 1
			var name string
			if wide && len(rec.data) >= 8+2*cch {
				u := make([]uint16, cch)
				for i := range u {
					u[i] = binary.LittleEndian.Uint16(rec.data[8+2*i:])
				}
				name = string(utf16.Decode(u))
			} else if len(rec.data) >= 8+cch {
				name = string(rec.data[8 : 8+cch])
			}
			if name == sheetName {
				sheetPos = int(binary.LittleEndian.Uint32(rec.data[0:]))
			}
		case 0x00FC: // SST
			inSST = true
			segs = [][]byte{rec.data}
		}
		if depth == 0 && rec.id == 0x000A {
			break // end of the workbook globals
		}
	}
	if err := flushSST(); err != nil {
		return nil, err
	}
	if sheetPos < 0 || sheetPos >= len(wb) {
		return nil, fmt.Errorf("xls: no sheet named %q", sheetName)
	}

	var rows xlsSheet
	set := func(r, c int, v xlsCell) {
		if r < 0 || r > 20000 || c < 0 || c > 255 {
			return
		}
		for len(rows) <= r {
			rows = append(rows, nil)
		}
		for len(rows[r]) <= c {
			rows[r] = append(rows[r], xlsCell{})
		}
		rows[r][c] = v
	}
	pos = sheetPos
	depth = 0
	pendingStr := [2]int{-1, -1}
	for {
		rec, next, ok := biffNext(wb, pos)
		if !ok {
			break
		}
		pos = next
		d := rec.data
		le := binary.LittleEndian
		switch rec.id {
		case 0x0809:
			depth++
		case 0x000A:
			depth--
		case 0x00FD: // LABELSST
			if len(d) >= 10 {
				i := int(le.Uint32(d[6:]))
				if i < len(sst) {
					set(int(le.Uint16(d)), int(le.Uint16(d[2:])), xlsCell{Str: sst[i], IsStr: true})
				}
			}
		case 0x0203: // NUMBER
			if len(d) >= 14 {
				set(int(le.Uint16(d)), int(le.Uint16(d[2:])), xlsCell{Num: math.Float64frombits(le.Uint64(d[6:])), IsNum: true})
			}
		case 0x027E: // RK
			if len(d) >= 10 {
				set(int(le.Uint16(d)), int(le.Uint16(d[2:])), xlsCell{Num: rkValue(le.Uint32(d[6:])), IsNum: true})
			}
		case 0x00BD: // MULRK
			if len(d) >= 6 {
				row, c0 := int(le.Uint16(d)), int(le.Uint16(d[2:]))
				for i := 4; i+6 <= len(d)-2; i += 6 {
					set(row, c0+(i-4)/6, xlsCell{Num: rkValue(le.Uint32(d[i+2:])), IsNum: true})
				}
			}
		case 0x0006: // FORMULA: the stored result
			if len(d) >= 14 {
				row, col := int(le.Uint16(d)), int(le.Uint16(d[2:]))
				if le.Uint16(d[12:]) == 0xFFFF {
					if d[6] == 0 { // string result follows in a STRING record
						pendingStr = [2]int{row, col}
					}
				} else {
					set(row, col, xlsCell{Num: math.Float64frombits(le.Uint64(d[6:])), IsNum: true})
				}
			}
		case 0x0207: // STRING (result of the preceding formula)
			if pendingStr[0] >= 0 && len(d) >= 3 {
				cch := int(le.Uint16(d))
				if d[2]&1 == 1 && len(d) >= 3+2*cch {
					u := make([]uint16, cch)
					for i := range u {
						u[i] = le.Uint16(d[3+2*i:])
					}
					set(pendingStr[0], pendingStr[1], xlsCell{Str: string(utf16.Decode(u)), IsStr: true})
				} else if len(d) >= 3+cch {
					set(pendingStr[0], pendingStr[1], xlsCell{Str: string(d[3 : 3+cch]), IsStr: true})
				}
				pendingStr = [2]int{-1, -1}
			}
		}
		if depth <= 0 && rec.id == 0x000A {
			break
		}
	}
	return rows, nil
}
