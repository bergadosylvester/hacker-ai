package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Autumn-27/artex/agent"
	"github.com/Autumn-27/artex/db"
)

func TestCollaborationConfigurationLimits(t *testing.T) {
	cfg := defaultCollaborationConfig()
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
	cfg.Enabled, cfg.ProfileIDs = true, []int64{1, 2, 3, 4}
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*collaborationConfig){
		func(c *collaborationConfig) { c.ProfileIDs = nil },
		func(c *collaborationConfig) { c.ProfileIDs = []int64{1, 1} },
		func(c *collaborationConfig) { c.ProfileIDs = []int64{-1} },
		func(c *collaborationConfig) { c.MaxParallel = 9 },
		func(c *collaborationConfig) { c.MaxCalls = 3 },
		func(c *collaborationConfig) { c.TimeoutSeconds = 0 },
	} {
		bad := cfg
		mutate(&bad)
		if bad.validate() == nil {
			t.Fatalf("accepted invalid config: %+v", bad)
		}
	}
}

func TestCollaborationSettingsAndBrokerPG(t *testing.T) {
	t.Setenv("ARTEX_JWT_KEY_DIR", t.TempDir())
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		db.SkipPGUnavailable(t, err)
	}
	defer m.Close()
	var providerCalls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		providerCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer fixture-encrypted-key" {
			t.Error("saved key did not reach its provider")
		}
		text := `{"status":"ok","content":{"summary":"fixture"}}`
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": text}, "finish_reason": "stop"}}})
	}))
	defer provider.Close()
	t.Setenv(LLMPrivateEndpointsEnv, strings.TrimPrefix(provider.URL, "http://"))
	id, err := m.pg.SaveProfile(&db.LLMProfile{Name: "Collaboration fixture", Format: "openai", Model: "fixture-model", BaseURL: provider.URL + "/v1", APIKey: "fixture-encrypted-key"})
	if err != nil {
		t.Fatal(err)
	}
	defer m.pg.DeleteProfile(id)
	s := &Server{m: m, jwtKey: []byte("0123456789abcdef0123456789abcdef")}
	h := s.requireAuth(s.requirePerm(s.apiRoutes()))
	token, _ := signJWT(s.jwtKey)
	do := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	var encrypted string
	if err := m.pg.QueryRow("SELECT api_key FROM llm_profiles WHERE id=$1", id).Scan(&encrypted); err != nil || !strings.HasPrefix(encrypted, "enc:v1:") {
		t.Fatal("profile key was not encrypted")
	}
	before, _, _ := m.pg.GetSetting(collaborationSetting)
	defer func() {
		if before != "" {
			m.pg.SetSetting(collaborationSetting, before)
		} else {
			m.pg.Exec("DELETE FROM settings WHERE key=$1", collaborationSetting)
		}
	}()
	cfg := defaultCollaborationConfig()
	cfg.Enabled, cfg.ProfileIDs = true, []int64{id}
	encoded, _ := json.Marshal(cfg)
	if w := do("PUT", "/api/llm/collaboration", string(encoded)); w.Code != 200 {
		t.Fatalf("save config: %d %s", w.Code, w.Body)
	}
	if w := do("GET", "/api/llm/collaboration", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"enabled":true`) {
		t.Fatal("settings did not round-trip")
	}
	if w := do("GET", "/api/llm/profiles", ""); strings.Contains(w.Body.String(), "fixture-encrypted-key") || strings.Contains(w.Body.String(), "enc:v1:") {
		t.Fatal("profile API exposed a key")
	}
	request, _ := json.Marshal(collaborationGenerateRequest{ProfileID: id, Stage: "analysis", Input: `{"snapshot":"fixture"}`})
	if w := do("POST", "/api/llm/collaboration/generate", string(request)); w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"ok"`) {
		t.Fatalf("broker: %d %s", w.Code, w.Body)
	}
	if providerCalls.Load() != 1 {
		t.Fatal("wrong number of provider calls")
	}
	other, _ := json.Marshal(collaborationGenerateRequest{ProfileID: id + 10000, Stage: "analysis", Input: "fixture"})
	if w := do("POST", "/api/llm/collaboration/generate", string(other)); w.Code != 403 || providerCalls.Load() != 1 {
		t.Fatal("non-member reached the provider")
	}
}

func TestCollaborationBrokerUsesSavedProtocolAndNeverExposesCredentials(t *testing.T) {
	for _, format := range []string{"openai", "anthropic", "openai-responses", "ollama"} {
		t.Run(format, func(t *testing.T) {
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if format == "anthropic" {
					if r.Header.Get("X-Api-Key") != "fixture-provider-key" {
						t.Error("wrong provider credential")
					}
				} else if r.Header.Get("Authorization") != "Bearer fixture-provider-key" {
					t.Error("wrong provider credential")
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				if _, ok := body["tools"]; ok {
					t.Error("tool schemas entered a tool-less request")
				}
				if body["model"] != "fixture-model" {
					t.Error("profile model not used")
				}
				text := `{"status":"ok","content":{"summary":"fixture"}}`
				var response any
				switch format {
				case "anthropic":
					response = map[string]any{"type": "message", "role": "assistant", "content": []any{map[string]any{"type": "text", "text": text}}, "stop_reason": "end_turn"}
				case "openai-responses":
					response = map[string]any{"status": "completed", "output": []any{map[string]any{"type": "message", "role": "assistant", "content": []any{map[string]any{"type": "output_text", "text": text}}}}}
				default:
					response = map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": text}, "finish_reason": "stop"}}}
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(response)
			}))
			defer srv.Close()
			t.Setenv(LLMPrivateEndpointsEnv, strings.TrimPrefix(srv.URL, "http://"))
			base := srv.URL
			if format != "anthropic" {
				base += "/v1"
			}
			cfg := agent.ConfigFrom(format, "fixture-model", base, "fixture-provider-key", "")
			s := &Server{}
			reply := s.completeCollaboration(context.Background(), cfg, collaborationGenerateRequest{Stage: "analysis", Input: `{"snapshot":"fixture"}`})
			if reply.Status != "ok" || calls.Load() != 1 {
				t.Fatalf("protocol %s failed: %+v calls=%d", format, reply, calls.Load())
			}
			raw, _ := json.Marshal(reply)
			if strings.Contains(string(raw), "fixture-provider-key") {
				t.Fatal("provider key leaked")
			}
		})
	}
}

func TestCollaborationBrokerStopsNativeRefusalsAndCrossOriginRedirects(t *testing.T) {
	refusal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"refusal":"A native provider refusal"},"finish_reason":"stop"}]}`)
	}))
	defer refusal.Close()
	t.Setenv(LLMPrivateEndpointsEnv, strings.TrimPrefix(refusal.URL, "http://"))
	s := &Server{}
	cfg := agent.ConfigFrom("openai", "fixture", refusal.URL+"/v1", "fixture-secret", "")
	if reply := s.completeCollaboration(context.Background(), cfg, collaborationGenerateRequest{Stage: "analysis", Input: "fixture"}); reply.Status != "needs_review" {
		t.Fatalf("refusal was not preserved: %+v", reply)
	}
	var secondCalls atomic.Int32
	second := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { secondCalls.Add(1) }))
	defer second.Close()
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, second.URL, http.StatusTemporaryRedirect)
	}))
	defer first.Close()
	t.Setenv(LLMPrivateEndpointsEnv, strings.TrimPrefix(first.URL, "http://")+","+strings.TrimPrefix(second.URL, "http://"))
	cfg = agent.ConfigFrom("anthropic", "fixture", first.URL, "fixture-secret", "")
	reply := s.completeCollaboration(context.Background(), cfg, collaborationGenerateRequest{Stage: "analysis", Input: "fixture"})
	if secondCalls.Load() != 0 || reply.Status != "unavailable" {
		t.Fatal("saved credential followed a cross-origin redirect")
	}
}

func TestCollaborationTaskDefaultsPreserveExplicitChoicesAndControls(t *testing.T) {
	cfg := defaultCollaborationConfig()
	cfg.Enabled, cfg.UseForTasks, cfg.ProfileIDs = true, true, []int64{1, 2, 3}
	for _, marker := range []string{"BOMBAI_BLUEPRINT_V1", "BOMBAI_ASSAULT_V1"} {
		req := createTaskReq{Description: marker + "\nTarget: https://example.test"}
		collaborationTaskDefaults(&req, cfg)
		if len(req.LLMProfileIDs) != 3 || req.LLMRotate == nil || !*req.LLMRotate {
			t.Fatalf("missing team defaults: %+v", req)
		}
		req.LLMProfileIDs[0] = 99
		if cfg.ProfileIDs[0] != 1 {
			t.Fatal("task aliases shared team settings")
		}
	}
	for _, description := range []string{"ordinary task", "BOMBAI_BLUEPRINT_V1-fake\n"} {
		req := createTaskReq{Description: description}
		collaborationTaskDefaults(&req, cfg)
		if len(req.LLMProfileIDs) > 0 {
			t.Fatal("changed an unrelated task")
		}
	}
	noRotate := false
	req := createTaskReq{Description: "BOMBAI_BLUEPRINT_V1\n", LLMProfileIDs: []int64{9}, LLMRotate: &noRotate}
	collaborationTaskDefaults(&req, cfg)
	if req.LLMProfileIDs[0] != 9 || *req.LLMRotate {
		t.Fatal("overrode explicit task settings")
	}
}

func TestCollaborationReplyRefusalAndCapabilityAreDistinct(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{`{"status":"ok","content":{"summary":"A policy page is observed."}}`, "ok"},
		{`{"status":"cannot_supply","content":null}`, "cannot_supply"},
		{`{"status":"needs_review","content":"sensitive detail"}`, "needs_review"},
		{"I cannot help with that request.", "needs_review"},
	} {
		reply, err := decodeCollaborationReply(tc.raw)
		if err != nil || reply.Status != tc.want {
			t.Fatalf("%q: %+v %v", tc.raw, reply, err)
		}
		if reply.Status == "needs_review" && string(reply.Content) != "null" {
			t.Fatal("leaked refusal details")
		}
	}
	for _, raw := range []string{`{"status":"ok","content":null}`, `{"status":"approve_scope","content":{}}`, `{"status":`} {
		if _, err := decodeCollaborationReply(raw); err == nil {
			t.Fatalf("accepted invalid envelope: %s", raw)
		}
	}
}

type collaborationRoundTripper func(*http.Request) (*http.Response, error)

func (f collaborationRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCollaborationTransportPreservesNativeRefusals(t *testing.T) {
	for _, raw := range []string{
		`{"choices":[{"message":{"refusal":"declined"},"finish_reason":"stop"}]}`,
		`{"output":[{"type":"message","content":[{"type":"refusal","refusal":"declined"}]}]}`,
		`{"stop_reason":"refusal","content":[]}`,
		`{"choices":[{"finish_reason":"content_filter"}]}`,
	} {
		tr := &collaborationTransport{base: collaborationRoundTripper(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(raw))}, nil
		})}
		response, err := tr.RoundTrip(httptest.NewRequest("POST", "http://example.test", nil))
		if err != nil {
			t.Fatal(err)
		}
		got, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if !tr.refused.Load() || string(got) != raw {
			t.Fatal("native refusal lost or provider body altered")
		}
	}
	var safe any
	json.Unmarshal([]byte(`{"content":"The page says refusal and safety in its text."}`), &safe)
	if nativeCollaborationRefusal(safe) {
		t.Fatal("classified quoted page content as a native refusal")
	}
}

func TestCollaborationRoutesRequireAuthentication(t *testing.T) {
	s := &Server{m: &Manager{}, jwtKey: []byte("0123456789abcdef0123456789abcdef")}
	h := s.requireAuth(s.requirePerm(s.apiRoutes()))
	for _, tc := range []struct{ method, path string }{
		{"GET", "/api/llm/collaboration"}, {"PUT", "/api/llm/collaboration"}, {"POST", "/api/llm/collaboration/generate"},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`)))
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("unprotected route %s: %d", tc.path, w.Code)
		}
		token, _ := signJWT(s.jwtKey)
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`))
		r.Header.Set("Authorization", "Bearer "+token)
		w = httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusServiceUnavailable {
			t.Fatalf("authenticated route did not reach PG availability check: %d", w.Code)
		}
	}
}
