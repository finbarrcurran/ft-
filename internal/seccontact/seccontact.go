// Package seccontact holds the contact SEC asks automated clients to declare.
// The value is sent as the User-Agent to sec.gov only; it is never logged,
// stored or put in an error message.
package seccontact

import (
	"errors"
	"net/http"
	"os"
	"strings"
)

// Env names the variable holding the contact, "Name email@domain".
const Env = "FT_SEC_CONTACT"

// ErrNotSet means the variable is unset or not "Name email@domain".
var ErrNotSet = errors.New(Env + " is not set, or is not in the form 'Name email@domain'")

// Valid reports whether c has the form "Name email@domain".
func Valid(c string) bool {
	if strings.ContainsAny(c, "\r\n\t") {
		return false
	}
	f := strings.Fields(c)
	if len(f) < 2 {
		return false
	}
	for _, w := range f {
		if at := strings.Index(w, "@"); at > 0 && strings.Contains(w[at+1:], ".") {
			return true
		}
	}
	return false
}

// Get returns the declared contact, or ErrNotSet.
func Get() (string, error) {
	c := strings.TrimSpace(os.Getenv(Env))
	if !Valid(c) {
		return "", ErrNotSet
	}
	return c, nil
}

// CheckRedirect is for http.Client: the contact must not follow a redirect off sec.gov.
func CheckRedirect(req *http.Request, via []*http.Request) error {
	h := req.URL.Hostname()
	if len(via) > 3 || req.URL.Scheme != "https" || (h != "sec.gov" && !strings.HasSuffix(h, ".sec.gov")) {
		return errors.New("redirect refused")
	}
	return nil
}
