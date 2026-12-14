package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/mux"
	"golang.org/x/crypto/bcrypt"
)

// --- JWT secret configuration ---

func TestLoadJWTSecret(t *testing.T) {
	original := jwtSecret
	defer func() { jwtSecret = original }()

	cases := []struct {
		name    string
		secret  string
		wantErr bool
	}{
		{"unset", "", true},
		{"too short", "short-secret", true},
		{"legacy hard-coded default", "supersecret123changeinprod", true},
		{"documented placeholder", "change-this-to-a-long-random-secret-32-chars-min", true},
		{"valid", "a-sufficiently-long-test-secret-0123456789", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("JWT_SECRET", tc.secret)
			jwtSecret = nil
			err := loadJWTSecret()
			if tc.wantErr && err == nil {
				t.Errorf("expected error for secret %q, got nil", tc.secret)
			}
			if !tc.wantErr {
				if err != nil {
					t.Errorf("unexpected error: %v", err)
				}
				if string(jwtSecret) != tc.secret {
					t.Errorf("jwtSecret = %q, want %q", jwtSecret, tc.secret)
				}
			}
		})
	}
}

// --- Security headers / body limits ---

func TestSecurityHeadersMiddleware(t *testing.T) {
	called := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusNoContent)
	})
	w := httptest.NewRecorder()
	securityHeadersMiddleware(next).ServeHTTP(w, httptest.NewRequest("GET", "/", nil))

	if !called {
		t.Fatal("next handler was not called")
	}
	csp := w.Header().Get("Content-Security-Policy")
	for _, want := range []string{"default-src 'self'", "frame-ancestors 'none'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP %q missing %q", csp, want)
		}
	}
	if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := w.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Errorf("X-Frame-Options = %q, want DENY", got)
	}
	if got := w.Header().Get("Referrer-Policy"); got == "" {
		t.Error("Referrer-Policy header missing")
	}
}

func TestMaxBytesMiddlewareRejectsOversizedBodies(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 1024)
		if _, err := r.Body.Read(buf); err != nil {
			http.Error(w, "read failed", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	handler := maxBytesMiddleware(8)(next)

	small := httptest.NewRecorder()
	handler.ServeHTTP(small, httptest.NewRequest("POST", "/", strings.NewReader("tiny")))
	if small.Code != http.StatusOK {
		t.Errorf("small body: got %d, want 200", small.Code)
	}

	large := httptest.NewRecorder()
	handler.ServeHTTP(large, httptest.NewRequest("POST", "/", strings.NewReader(strings.Repeat("x", 64))))
	if large.Code != http.StatusBadRequest {
		t.Errorf("oversized body: got %d, want 400 from read failure", large.Code)
	}
}

func TestDecodeJSONBodyTooLarge(t *testing.T) {
	var dst struct {
		Email string `json:"email"`
	}
	body := `{"email":"` + strings.Repeat("x", maxJSONBodyBytes) + `"}`
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(body))
	if decodeJSONBody(w, req, &dst) {
		t.Fatal("expected decodeJSONBody to reject oversized body")
	}
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("got %d, want 413", w.Code)
	}

	w2 := httptest.NewRecorder()
	req2 := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"email":"a@b.c"}`))
	if !decodeJSONBody(w2, req2, &dst) {
		t.Errorf("expected valid small body to decode, got status %d", w2.Code)
	}
	if dst.Email != "a@b.c" {
		t.Errorf("decoded email = %q, want a@b.c", dst.Email)
	}
}

// --- Rate limiting ---

func TestRateLimiterWindow(t *testing.T) {
	current := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	limiter := newRateLimiter(3, time.Minute)
	limiter.now = func() time.Time { return current }

	for i := 1; i <= 3; i++ {
		if !limiter.allow("203.0.113.1") {
			t.Fatalf("attempt %d should be allowed", i)
		}
	}
	if limiter.allow("203.0.113.1") {
		t.Fatal("4th attempt inside window should be denied")
	}
	if !limiter.allow("203.0.113.2") {
		t.Fatal("different key should be allowed")
	}
	current = current.Add(61 * time.Second)
	if !limiter.allow("203.0.113.1") {
		t.Fatal("attempt after window should be allowed")
	}
}

func TestRateLimiterMiddlewareReturns429(t *testing.T) {
	limiter := newRateLimiter(1, time.Minute)
	next := limiter.handler(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	req1 := httptest.NewRequest("POST", "/api/auth/login", nil)
	req1.RemoteAddr = "203.0.113.9:54321"
	w1 := httptest.NewRecorder()
	next(w1, req1)
	if w1.Code != http.StatusOK {
		t.Fatalf("first attempt: got %d, want 200", w1.Code)
	}

	req2 := httptest.NewRequest("POST", "/api/auth/login", nil)
	req2.RemoteAddr = "203.0.113.9:54321"
	w2 := httptest.NewRecorder()
	next(w2, req2)
	if w2.Code != http.StatusTooManyRequests {
		t.Errorf("second attempt: got %d, want 429", w2.Code)
	}
	if got := w2.Header().Get("Retry-After"); got != "60" {
		t.Errorf("Retry-After = %q, want 60", got)
	}
}

func TestClientIPUsesForwardedFor(t *testing.T) {
	// The trusted reverse proxy appends the real client IP as the LAST
	// entry; earlier entries may be attacker-supplied and must be ignored.
	req := httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "10.0.0.1:8080"
	req.Header.Set("X-Forwarded-For", "203.0.113.66, 198.51.100.7")
	if got := clientIP(req); got != "198.51.100.7" {
		t.Errorf("clientIP = %q, want last entry 198.51.100.7", got)
	}

	reqSpoofed := httptest.NewRequest("GET", "/", nil)
	reqSpoofed.RemoteAddr = "10.0.0.1:8080"
	reqSpoofed.Header.Set("X-Forwarded-For", "1.2.3.4, 198.51.100.7")
	if got := clientIP(reqSpoofed); got != "198.51.100.7" {
		t.Errorf("spoofed XFF: clientIP = %q, want 198.51.100.7 (rate-limit key must not follow the spoofed entry)", got)
	}
}

// --- Auth cookie ---

func TestSetAuthCookieAttributes(t *testing.T) {
	t.Setenv("COOKIE_SECURE", "true")
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/auth/login", nil)
	setAuthCookie(w, req, "some-token-value")

	var cookie *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == "token" {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("no token cookie set")
	}
	if !cookie.HttpOnly {
		t.Error("cookie must be HttpOnly")
	}
	if !cookie.Secure {
		t.Error("cookie must be Secure when COOKIE_SECURE=true")
	}
	if cookie.SameSite != http.SameSiteLaxMode {
		t.Errorf("SameSite = %v, want Lax", cookie.SameSite)
	}
	if cookie.Value != "some-token-value" || cookie.Path != "/" {
		t.Errorf("unexpected cookie value/path: %q %q", cookie.Value, cookie.Path)
	}
}

func TestAuthCookieSecureDefaultsOffForPlainHTTP(t *testing.T) {
	t.Setenv("COOKIE_SECURE", "")
	req := httptest.NewRequest("POST", "/api/auth/login", nil)
	if authCookieSecure(req) {
		t.Error("plain HTTP without env override should not require Secure")
	}
	req.Header.Set("X-Forwarded-Proto", "https")
	if !authCookieSecure(req) {
		t.Error("X-Forwarded-Proto https should enable Secure")
	}
}

// --- Login behaviour ---

func TestLoginCookieOnlyAndUniformErrors(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	// Valid login: token travels ONLY in the httpOnly cookie.
	body, _ := json.Marshal(map[string]string{"email": "testadmin@example.com", "password": "admin123"})
	req := httptest.NewRequest("POST", "/api/auth/login", bytes.NewReader(body))
	w := httptest.NewRecorder()
	loginHandler(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("valid login: got %d (%s)", w.Code, w.Body.String())
	}
	var resp map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("parse login response: %v", err)
	}
	if _, ok := resp["token"]; ok {
		t.Error("login response must not contain the token in the body")
	}
	var tokenCookie *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == "token" {
			tokenCookie = c
		}
	}
	if tokenCookie == nil || tokenCookie.Value == "" {
		t.Fatal("login must set the token cookie")
	}
	parsed, err := jwt.Parse(tokenCookie.Value, func(tok *jwt.Token) (interface{}, error) {
		return jwtSecret, nil
	})
	if err != nil || !parsed.Valid {
		t.Errorf("cookie token invalid: %v", err)
	}

	// Unapproved account: identical response to a wrong password.
	hash, _ := bcrypt.GenerateFromPassword([]byte("password1234"), bcrypt.DefaultCost)
	if _, err := db.Exec(`INSERT INTO users (email, password_hash, name, role, approved) VALUES ($1,$2,'Pending','user',false)`,
		"pending@example.com", hash); err != nil {
		t.Fatalf("insert pending user: %v", err)
	}
	post := func(email, pw string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(map[string]string{"email": email, "password": pw})
		rec := httptest.NewRecorder()
		loginHandler(rec, httptest.NewRequest("POST", "/api/auth/login", bytes.NewReader(b)))
		return rec
	}
	unapproved := post("pending@example.com", "password1234")
	wrongPw := post("testadmin@example.com", "wrongpassword")
	if unapproved.Code != http.StatusUnauthorized || wrongPw.Code != http.StatusUnauthorized {
		t.Fatalf("statuses: unapproved=%d wrongpw=%d, want both 401", unapproved.Code, wrongPw.Code)
	}
	if strings.TrimSpace(unapproved.Body.String()) != strings.TrimSpace(wrongPw.Body.String()) {
		t.Errorf("error bodies differ: unapproved=%q wrongpw=%q (account-state leak)",
			unapproved.Body.String(), wrongPw.Body.String())
	}

	// Oversized body rejected with 413.
	huge := `{"email":"testadmin@example.com","password":"admin123","pad":"` + strings.Repeat("x", maxJSONBodyBytes) + `"}`
	wHuge := httptest.NewRecorder()
	loginHandler(wHuge, httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(huge)))
	if wHuge.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("oversized login: got %d, want 413", wHuge.Code)
	}
}

func TestMeHandler(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, Claims{
		Email: "testadmin@example.com",
		Role:  "admin",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	})
	tokenString, err := token.SignedString(jwtSecret)
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	req := httptest.NewRequest("GET", "/api/auth/me", nil)
	req.AddCookie(&http.Cookie{Name: "token", Value: tokenString})
	w := httptest.NewRecorder()
	authMiddleware(http.HandlerFunc(meHandler)).ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("me with valid cookie: got %d (%s)", w.Code, w.Body.String())
	}
	var me struct {
		Email string `json:"email"`
		Role  string `json:"role"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &me); err != nil {
		t.Fatalf("parse me response: %v", err)
	}
	if me.Email != "testadmin@example.com" || me.Role != "admin" {
		t.Errorf("me = %+v, want testadmin/admin", me)
	}

	w2 := httptest.NewRecorder()
	authMiddleware(http.HandlerFunc(meHandler)).ServeHTTP(w2, httptest.NewRequest("GET", "/api/auth/me", nil))
	if w2.Code != http.StatusUnauthorized {
		t.Errorf("me without cookie: got %d, want 401", w2.Code)
	}
}

// --- Password reset tokens are hashed at rest ---

func digestOf(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func TestPasswordResetUsesHashedTokens(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	var userID int
	if err := db.QueryRow("SELECT id FROM users WHERE email = $1", "testadmin@example.com").Scan(&userID); err != nil {
		t.Fatalf("find admin: %v", err)
	}

	reset := func(token, password string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(map[string]string{"token": token, "password": password})
		rec := httptest.NewRecorder()
		passwordResetHandler(rec, httptest.NewRequest("POST", "/api/auth/reset-password", bytes.NewReader(b)))
		return rec
	}

	// Too-short password (8 chars) rejected even with a valid token.
	rawShort := "short-pw-token"
	if _, err := db.Exec(`INSERT INTO password_resets (user_id, token, expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
		userID, digestOf(rawShort)); err != nil {
		t.Fatalf("insert reset row: %v", err)
	}
	if w := reset(rawShort, "shortpw8"); w.Code != http.StatusBadRequest {
		t.Errorf("8-char password: got %d, want 400", w.Code)
	}

	// The stored digest itself must not work as a bearer token.
	raw := "raw-reset-token-for-test"
	digest := digestOf(raw)
	if _, err := db.Exec(`INSERT INTO password_resets (user_id, token, expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
		userID, digest); err != nil {
		t.Fatalf("insert reset row: %v", err)
	}
	if w := reset(digest, "newpassword1234"); w.Code != http.StatusUnauthorized {
		t.Errorf("digest-as-token: got %d, want 401", w.Code)
	}

	// The raw (emailed) token works against the stored digest.
	if w := reset(raw, "newpassword1234"); w.Code != http.StatusOK {
		t.Fatalf("raw token: got %d (%s), want 200", w.Code, w.Body.String())
	}
	var storedHash string
	if err := db.QueryRow("SELECT password_hash FROM users WHERE id = $1", userID).Scan(&storedHash); err != nil {
		t.Fatalf("read password hash: %v", err)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(storedHash), []byte("newpassword1234")); err != nil {
		t.Errorf("password was not updated: %v", err)
	}
	var remaining int
	if err := db.QueryRow("SELECT COUNT(*) FROM password_resets WHERE token = $1", digest).Scan(&remaining); err != nil {
		t.Fatalf("count reset rows: %v", err)
	}
	if remaining != 0 {
		t.Error("reset token row should be deleted after use")
	}
}

func TestStoreResetTokenHashesAtRest(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	var userID int
	if err := db.QueryRow("SELECT id FROM users WHERE email = $1", "testadmin@example.com").Scan(&userID); err != nil {
		t.Fatalf("find admin: %v", err)
	}
	if err := storeResetToken(userID, "store-me-raw-token"); err != nil {
		t.Fatalf("storeResetToken: %v", err)
	}
	var stored string
	if err := db.QueryRow("SELECT token FROM password_resets WHERE user_id = $1", userID).Scan(&stored); err != nil {
		t.Fatalf("read stored token: %v", err)
	}
	if stored == "store-me-raw-token" {
		t.Fatal("reset token stored in plaintext")
	}
	if stored != digestOf("store-me-raw-token") {
		t.Errorf("stored token = %q, want sha256 digest of raw token", stored)
	}
}

// --- Photo responses are never shared-cacheable ---

func TestPhotoContentNoStoreHeader(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	path := filepath.Join(t.TempDir(), "photo.jpg")
	if err := os.WriteFile(path, []byte("fake-jpeg-bytes"), 0644); err != nil {
		t.Fatalf("write temp photo: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO photos (filepath, filename, collection) VALUES ($1,$2,'digital')`, path, "photo.jpg"); err != nil {
		t.Fatalf("insert photo: %v", err)
	}
	var id int
	if err := db.QueryRow("SELECT id FROM photos WHERE filepath = $1", path).Scan(&id); err != nil {
		t.Fatalf("find photo: %v", err)
	}

	req := httptest.NewRequest("GET", fmt.Sprintf("/api/photos/%d/content", id), nil)
	req = mux.SetURLVars(req, map[string]string{"id": fmt.Sprint(id)})
	w := httptest.NewRecorder()
	photoContentHandler(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("content: got %d (%s)", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Errorf("Cache-Control = %q, want 'private, no-store'", got)
	}
}

func TestPhotoThumbnailNoStoreHeader(t *testing.T) {
	db := setupTestDB(t)
	defer cleanupTestDB(db, t)

	dir := t.TempDir()
	path := filepath.Join(dir, "photo.jpg")
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("create temp photo: %v", err)
	}
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for x := 0; x < 4; x++ {
		for y := 0; y < 4; y++ {
			img.Set(x, y, color.RGBA{R: 255, A: 255})
		}
	}
	if err := jpeg.Encode(f, img, nil); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	f.Close()

	t.Setenv("THUMBNAIL_CACHE_DIR", filepath.Join(dir, "cache"))
	if _, err := db.Exec(`INSERT INTO photos (filepath, filename, collection) VALUES ($1,$2,'digital')`, path, "photo.jpg"); err != nil {
		t.Fatalf("insert photo: %v", err)
	}
	var id int
	if err := db.QueryRow("SELECT id FROM photos WHERE filepath = $1", path).Scan(&id); err != nil {
		t.Fatalf("find photo: %v", err)
	}

	req := httptest.NewRequest("GET", fmt.Sprintf("/thumbnails/%d", id), nil)
	req = mux.SetURLVars(req, map[string]string{"id": fmt.Sprint(id)})
	w := httptest.NewRecorder()
	photoThumbnailHandler(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("thumbnail: got %d (%s)", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Errorf("Cache-Control = %q, want 'private, no-store'", got)
	}
}
