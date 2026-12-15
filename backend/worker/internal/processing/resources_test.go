package processing

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"
)

func TestResourceContract(t *testing.T) {
	job := Job{MaterialID: "0c2812a6-c041-45d2-8cf0-a0af6149b950", AttemptNo: 1}
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 504))
	makeResource := func(id string, size int) Resource {
		data := append([]byte{}, png...)
		data = append(data, make([]byte, size-len(data))...)
		hash := sha256.Sum256(data)
		return Resource{ID: id, ContentType: "image/png", Data: data, SHA256: hex.EncodeToString(hash[:])}
	}
	for _, tc := range []struct {
		name      string
		resources []Resource
		valid     bool
	}{
		{"empty", []Resource{}, true},
		{"exact image limit", []Resource{makeResource("1-1", 5242880)}, true},
		{"image limit plus byte", []Resource{makeResource("1-1", 5242881)}, false},
		{"exact article limit", []Resource{makeResource("1-1", 5242880), makeResource("1-2", 5242880), makeResource("1-3", 5242880), makeResource("1-4", 5242880)}, true},
		{"article plus byte", []Resource{makeResource("1-1", 5242880), makeResource("1-2", 5242880), makeResource("1-3", 5242880), makeResource("1-4", 5242369), makeResource("1-5", 512)}, false},
		{"duplicate", []Resource{makeResource("1-1", 512), makeResource("1-1", 512)}, false},
		{"other attempt", []Resource{makeResource("2-1", 512)}, false},
		{"path traversal", []Resource{makeResource("../key", 512)}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := Result{Resources: tc.resources}
			for _, r := range tc.resources {
				result.HTML += `<img src="` + resourceURL(job, r.ID) + `" alt="caption">`
			}
			if validResources(job, result) != tc.valid {
				t.Fatal("wrong resource validation")
			}
		})
	}
	for _, count := range []int{100, 101} {
		result := Result{Resources: []Resource{}}
		for i := 1; i <= count; i++ {
			r := makeResource("1-"+strconv.Itoa(i), 512)
			result.Resources = append(result.Resources, r)
		}
		for i := range result.Resources {
			result.Resources[i].ID = "1-" + strconv.Itoa(i+1)
			result.HTML += `<img src="` + resourceURL(job, result.Resources[i].ID) + `">`
		}
		if validResources(job, result) != (count == 100) {
			t.Fatal("object count boundary")
		}
	}
	for _, mutate := range []func(*Result){
		func(r *Result) { r.Resources[0].SHA256 = strings.Repeat("0", 64) },
		func(r *Result) { r.Resources[0].ContentType = "image/jpeg" },
		func(r *Result) { r.HTML = `<img src="https://external.test/a.png">` },
		func(r *Result) { r.HTML = `<img srcset="https://external.test/a.png 2x">` },
	} {
		r := makeResource("1-1", 512)
		result := Result{Resources: []Resource{r}, HTML: `<img src="` + resourceURL(job, r.ID) + `">`}
		mutate(&result)
		if validResources(job, result) {
			t.Fatal("unsafe transport accepted")
		}
	}
}
