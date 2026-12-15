package processing

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

const maxTransport = 30 * 1024 * 1024

type Resource struct {
	ID          string `json:"id"`
	ContentType string `json:"content_type"`
	Data        []byte `json:"data"`
	SHA256      string `json:"sha256"`
}

func resourceURL(job Job, id string) string {
	return "/api/materials/" + job.MaterialID + "/resources/" + id
}

func validResources(job Job, result Result) bool {
	if len(result.Resources) > 100 {
		return false
	}
	urls := map[string]bool{}
	total := 0
	for _, resource := range result.Resources {
		parts := strings.Split(resource.ID, "-")
		if len(parts) != 2 || parts[0] != strconv.Itoa(job.AttemptNo) {
			return false
		}
		index, err := strconv.Atoi(parts[1])
		if err != nil || index < 1 || index > 20000 || parts[1] != strconv.Itoa(index) {
			return false
		}
		src := resourceURL(job, resource.ID)
		if _, exists := urls[src]; exists {
			return false
		}
		urls[src] = false
		total += len(resource.Data)
		if len(resource.Data) == 0 || len(resource.Data) > 5242880 || total > 20971520 {
			return false
		}
		switch resource.ContentType {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
		default:
			return false
		}
		if http.DetectContentType(resource.Data) != resource.ContentType {
			return false
		}
		hash := sha256.Sum256(resource.Data)
		if resource.SHA256 != hex.EncodeToString(hash[:]) {
			return false
		}
	}
	// Independently check the resource boundary; Node's sanitizer owns article markup.
	tokens := html.NewTokenizer(strings.NewReader(result.HTML))
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if tokens.Err() != io.EOF {
				return false
			}
			break
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		token := tokens.Token()
		switch token.Data {
		case "style", "link", "script", "iframe", "object", "embed", "video", "audio", "source", "picture", "svg", "math", "base", "meta":
			return false
		}
		hasSrc := false
		for _, attr := range token.Attr {
			if attr.Namespace != "" || strings.HasPrefix(attr.Key, "on") {
				return false
			}
			switch attr.Key {
			case "src":
				if token.Data != "img" {
					return false
				}
				if _, ok := urls[attr.Val]; !ok {
					return false
				}
				urls[attr.Val] = true
				hasSrc = true
			case "srcset", "style", "background", "poster", "ping", "srcdoc":
				return false
			default:
				if strings.HasPrefix(attr.Key, "data-") {
					return false
				}
			}
		}
		if token.Data == "img" && !hasSrc {
			return false
		}
	}
	for _, referenced := range urls {
		if !referenced {
			return false
		}
	}
	return true
}
