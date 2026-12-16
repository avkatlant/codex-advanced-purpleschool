package processing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const version = "html-v3/readability-0.6.0/jsdom-31.0.1/dompurify-3.5.1"

func validResult(job Job) map[string]any {
	html := "<p>Проверочная статья</p>"
	hash := sha256.Sum256([]byte(html))
	return map[string]any{"protocol_version": 1, "material_id": job.MaterialID, "attempt_no": job.AttemptNo, "final_url": "http://example.com/article", "content_type": "text/html; charset=utf-8", "title": "Статья", "extractor_version": version, "html": html, "html_sha256": hex.EncodeToString(hash[:]), "quality": "complete", "diagnostics": []string{}}
}
func TestExtractorContract(t *testing.T) {
	job := Job{MaterialID: "0c2812a6-c041-45d2-8cf0-a0af6149b950", AttemptNo: 1, URL: "http://example.com/article", Deadline: time.Now().Add(time.Minute)}
	for _, test := range []struct {
		name  string
		patch map[string]any
		raw   string
	}{
		{name: "valid"}, {name: "version", patch: map[string]any{"protocol_version": 2}}, {name: "material", patch: map[string]any{"material_id": "wrong"}}, {name: "attempt", patch: map[string]any{"attempt_no": 2}}, {name: "extractor", patch: map[string]any{"extractor_version": "unknown"}}, {name: "empty", patch: map[string]any{"html": ""}}, {name: "checksum", patch: map[string]any{"html_sha256": strings.Repeat("0", 64)}}, {name: "quality", patch: map[string]any{"quality": "unknown"}}, {name: "partial-empty", patch: map[string]any{"quality": "partial"}}, {name: "partial-valid", patch: map[string]any{"quality": "partial", "diagnostics": []string{"teaser", "structure_loss"}}}, {name: "partial-unknown", patch: map[string]any{"quality": "partial", "diagnostics": []string{"secret"}}}, {name: "partial-duplicate", patch: map[string]any{"quality": "partial", "diagnostics": []string{"teaser", "teaser"}}}, {name: "diagnostic", patch: map[string]any{"diagnostics": []string{"loss"}}}, {name: "title", patch: map[string]any{"title": ""}}, {name: "type", patch: map[string]any{"content_type": "application/javascript"}}, {name: "url", patch: map[string]any{"final_url": "file:///secret"}}, {name: "truncated", raw: `{"protocol_version":1`}, {name: "trailing", raw: `{} {}`}, {name: "oversize", raw: strings.Repeat("x", maxTransport+1)},
	} {
		t.Run(test.name, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var request struct {
					ProtocolVersion int            `json:"protocol_version"`
					MaterialID      string         `json:"material_id"`
					AttemptNo       int            `json:"attempt_no"`
					Deadline        time.Time      `json:"deadline"`
					Limits          map[string]int `json:"limits"`
				}
				if r.URL.Path != "/extract" || r.Method != "POST" || json.NewDecoder(r.Body).Decode(&request) != nil || request.MaterialID != job.MaterialID || request.AttemptNo != 1 || request.ProtocolVersion != 1 || !request.Deadline.Equal(job.Deadline) || request.Limits["output_bytes"] != 1048576 {
					t.Error("invalid request contract")
				}
				w.Header().Set("Content-Type", "application/json")
				if test.raw != "" {
					w.Write([]byte(test.raw))
					return
				}
				result := validResult(job)
				for k, v := range test.patch {
					result[k] = v
				}
				json.NewEncoder(w).Encode(result)
			}))
			defer server.Close()
			worker := Worker{ExtractorURL: server.URL}
			result, code := worker.extract(context.Background(), job)
			if calls != 1 {
				t.Fatal("extractor called more than once")
			}
			if test.name == "valid" || test.name == "partial-valid" {
				if code != "" || result.HTML == "" {
					t.Fatal(code)
				}
			} else if code != "processing_failed" {
				t.Fatalf("got %q", code)
			}
		})
	}
}
func TestExtractorDoesNotRetryOrFollowRedirects(t *testing.T) {
	for _, mode := range []string{"redirect", "network", "deadline"} {
		t.Run(mode, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				switch mode {
				case "redirect":
					http.Redirect(w, r, "/other", 302)
				case "network":
					conn, _, _ := w.(http.Hijacker).Hijack()
					conn.Close()
				case "deadline":
					io.Copy(io.Discard, r.Body)
					<-r.Context().Done()
				}
			}))
			defer server.Close()
			worker := Worker{ExtractorURL: server.URL}
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			_, code := worker.extract(ctx, Job{Deadline: time.Now().Add(time.Second)})
			if code == "" || calls != 1 {
				t.Fatalf("calls=%d code=%q", calls, code)
			}
		})
	}
}

func TestExtractorTransportFailureIsTechnical(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		conn, _, _ := w.(http.Hijacker).Hijack()
		conn.Close()
	}))
	defer server.Close()
	worker := Worker{ExtractorURL: server.URL}
	_, code := worker.extract(t.Context(), Job{Deadline: time.Now().Add(time.Minute)})
	if code != "processing_failed" || calls != 1 {
		t.Fatalf("internal transport failure blamed on source: code=%s calls=%d", code, calls)
	}
}

func TestExtractorAccessErrors(t *testing.T) {
	for code, want := range map[string]string{
		"access_restricted": "access_restricted",
		"challenge":         "challenge",
		"PRIVATE":           "processing_failed",
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(422)
			json.NewEncoder(w).Encode(map[string]string{"code": code, "diagnostics": "PRIVATE"})
		}))
		worker := Worker{ExtractorURL: server.URL}
		_, got := worker.extract(t.Context(), Job{Deadline: time.Now().Add(time.Minute)})
		server.Close()
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
}
