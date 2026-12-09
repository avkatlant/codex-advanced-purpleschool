package articleurl

import "testing"

func TestNormalizeURL(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{
			name:  "already normalized",
			input: "https://example.com",
			want:  "https://example.com",
		},
		{
			name:  "lowercases scheme and host",
			input: "HTTPS://EXAMPLE.COM",
			want:  "https://example.com",
		},
		{
			name:  "converts HTTP to HTTPS",
			input: "http://example.com",
			want:  "https://example.com",
		},
		{
			name:  "removes tracking parameters and fragment",
			input: "https://example.com?utm_source=newsletter&utm_campaign=weekly#content",
			want:  "https://example.com",
		},
		{
			name:  "preserves article path and other query parameters",
			input: "https://example.com/Articles/Go?id=42&utm_medium=email&lang=ru#intro",
			want:  "https://example.com/Articles/Go?id=42&lang=ru",
		},
		{
			name:  "trims surrounding whitespace",
			input: " \thttps://example.com\n",
			want:  "https://example.com",
		},
		{
			name:    "rejects empty input",
			wantErr: true,
		},
		{
			name:    "rejects plain text",
			input:   "read this article",
			wantErr: true,
		},
		{
			name:    "rejects relative URL",
			input:   "/articles/go",
			wantErr: true,
		},
		{
			name:    "rejects URL without a host",
			input:   "https:///articles/go",
			wantErr: true,
		},
		{
			name:    "rejects unsupported scheme",
			input:   "ftp://example.com/article",
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Normalize(tt.input)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("Normalize(%q) = %q, want an error", tt.input, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("Normalize(%q) returned an unexpected error: %v", tt.input, err)
			}
			if got != tt.want {
				t.Errorf("Normalize(%q) = %q, want %q", tt.input, got, tt.want)
			}
		})
	}
}
