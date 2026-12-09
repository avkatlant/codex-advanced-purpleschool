package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

const (
	memoryKiB   = 19 * 1024
	iterations  = 2
	parallelism = 1
	saltBytes   = 16
	keyBytes    = 32
)

var passwordHashPrefix = fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$", argon2.Version, memoryKiB, iterations, parallelism)

func HashPassword(password string) string {
	salt := make([]byte, saltBytes)
	rand.Read(salt)
	digest := derivePasswordKey(password, salt)
	return passwordHashPrefix + base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(digest)
}

func MatchesPassword(password, encoded string) bool {
	if encoded == "" {
		// Perform the same Argon2id work when the email has no matching user.
		derivePasswordKey(password, make([]byte, saltBytes))
		return false
	}

	payload, ok := strings.CutPrefix(encoded, passwordHashPrefix)
	if !ok {
		return false
	}
	saltText, digestText, ok := strings.Cut(payload, "$")
	encoding := base64.RawStdEncoding.Strict()
	if !ok || len(saltText) != encoding.EncodedLen(saltBytes) || len(digestText) != encoding.EncodedLen(keyBytes) {
		return false
	}

	salt, err := encoding.DecodeString(saltText)
	if err != nil {
		return false
	}
	digest, err := encoding.DecodeString(digestText)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(digest, derivePasswordKey(password, salt)) == 1
}

func derivePasswordKey(password string, salt []byte) []byte {
	return argon2.IDKey([]byte(password), salt, iterations, memoryKiB, parallelism, keyBytes)
}
