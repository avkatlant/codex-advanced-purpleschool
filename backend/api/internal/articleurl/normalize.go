package articleurl

import (
	"fmt"
	"net/url"
	"strings"
)

// Normalize canonicalizes an absolute HTTP or HTTPS article URL.
func Normalize(input string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(input))
	if err != nil {
		return "", fmt.Errorf("parse URL: %w", err)
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return "", fmt.Errorf("expected an absolute HTTP or HTTPS URL with a host")
	}

	// Keep the order and original encoding of query parameters that survive filtering.
	parameters := strings.Split(parsed.RawQuery, "&")
	kept := parameters[:0]
	for _, parameter := range parameters {
		if parameter == "" {
			continue
		}
		rawKey, rawValue, _ := strings.Cut(parameter, "=")
		key, err := url.QueryUnescape(rawKey)
		if err != nil {
			return "", fmt.Errorf("decode query parameter name: %w", err)
		}
		if _, err := url.QueryUnescape(rawValue); err != nil {
			return "", fmt.Errorf("decode query parameter value: %w", err)
		}
		if !strings.HasPrefix(strings.ToLower(key), "utm_") {
			kept = append(kept, parameter)
		}
	}

	parsed.Scheme = "https"
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.RawQuery = strings.Join(kept, "&")
	parsed.ForceQuery = false
	parsed.Fragment = ""
	parsed.RawFragment = ""

	return parsed.String(), nil
}
