package processing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"
)

const maxResult = 1048576
const extractorVersion = "html-v3/readability-0.6.0/jsdom-31.0.1/dompurify-3.5.1"

type Result struct {
	Resources        []Resource `json:"resources"`
	ProtocolVersion  int        `json:"protocol_version"`
	MaterialID       string     `json:"material_id"`
	AttemptNo        int        `json:"attempt_no"`
	FinalURL         string     `json:"final_url"`
	ContentType      string     `json:"content_type"`
	Title            string     `json:"title"`
	ExtractorVersion string     `json:"extractor_version"`
	HTML             string     `json:"html"`
	HTMLSHA256       string     `json:"html_sha256"`
	Quality          string     `json:"quality"`
	Diagnostics      []string   `json:"diagnostics"`
}

var extractorClient = &http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true, MaxResponseHeaderBytes: 16384}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (w *Worker) extract(ctx context.Context, job Job) (Result, string) {
	var result Result
	body, _ := json.Marshal(struct {
		ProtocolVersion int            `json:"protocol_version"`
		MaterialID      string         `json:"material_id"`
		AttemptNo       int            `json:"attempt_no"`
		URL             string         `json:"url"`
		Deadline        any            `json:"deadline"`
		Limits          map[string]int `json:"limits"`
	}{1, job.MaterialID, job.AttemptNo, job.URL, job.Deadline, map[string]int{"html_bytes": 5242880, "dom_nodes": 20000, "output_bytes": maxResult}})
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(w.ExtractorURL, "/")+"/extract", bytes.NewReader(body))
	if err != nil {
		return result, "processing_failed"
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := extractorClient.Do(req)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return result, "timeout"
		}
		return result, "processing_failed"
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxTransport+1))
	if err != nil || len(data) > maxTransport || !utf8.Valid(data) {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return result, "timeout"
		}
		return result, "processing_failed"
	}
	media, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if media != "application/json" {
		return result, "processing_failed"
	}
	if response.StatusCode != 200 {
		var failure struct {
			Code string `json:"code"`
		}
		if json.Unmarshal(data, &failure) != nil {
			return result, "processing_failed"
		}
		switch failure.Code {
		case "deadline_exceeded":
			return result, "timeout"
		case "blocked_address", "dns_failed", "fetch_failed", "upstream_error", "redirect_limit", "unsupported_type", "html_too_large", "article_not_found", "access_restricted", "challenge", "unsupported_structure", "dom_too_large", "result_too_large":
			return result, failure.Code
		default:
			return result, "processing_failed"
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&result) != nil || decoder.Decode(new(any)) != io.EOF {
		return Result{}, "processing_failed"
	}
	target, err := url.Parse(result.FinalURL)
	hash := sha256.Sum256([]byte(result.HTML))
	contentType, parameters, _ := mime.ParseMediaType(result.ContentType)
	if result.ProtocolVersion != 1 || result.MaterialID != job.MaterialID || result.AttemptNo != job.AttemptNo || result.ExtractorVersion != extractorVersion || !validQuality(result.Quality, result.Diagnostics) || !validResources(job, result) || strings.TrimSpace(result.HTML) == "" || len(result.HTML) > maxResult || strings.TrimSpace(result.Title) == "" || len(result.Title) > 2048 || len(result.FinalURL) > 8192 || err != nil || target.Host == "" || target.User != nil || target.Fragment != "" || (target.Scheme != "http" && target.Scheme != "https") || contentType != "text/html" || parameters["charset"] != "utf-8" || result.HTMLSHA256 != hex.EncodeToString(hash[:]) {
		return Result{}, "processing_failed"
	}
	return result, ""
}

// Diagnostics are a closed internal vocabulary, never arbitrary source strings.
func validQuality(quality string, diagnostics []string) bool {
	if diagnostics == nil {
		return false
	}
	if quality == "complete" {
		return len(diagnostics) == 0
	}
	if quality != "partial" || len(diagnostics) == 0 || len(diagnostics) > 3 {
		return false
	}
	seen := map[string]bool{}
	for _, code := range diagnostics {
		if seen[code] {
			return false
		}
		switch code {
		case "teaser", "access_restricted", "structure_loss":
		default:
			return false
		}
		seen[code] = true
	}
	return true
}
