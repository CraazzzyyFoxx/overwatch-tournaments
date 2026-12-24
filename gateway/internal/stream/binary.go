package stream

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/apierr"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/rpc"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/upload"
)

const (
	// Matches the edge dispatcher's RPC ceiling.
	binaryRPCTimeout = 120 * time.Second
	maxUpload        = 12 << 20 // the worker accepts files up to 10 MB
)

// Binary serves the stream-service endpoint the generic JSON edge.Dispatcher
// can't: the multipart upload of a scene file, base64-encoded into the RPC body.
// Permission is enforced in the worker; the gateway only injects the identity.
type Binary struct {
	rpc      edge.RPCCaller
	identity edge.IdentityResolver
	log      *slog.Logger
}

// NewBinary builds the binary handler set.
func NewBinary(caller edge.RPCCaller, identity edge.IdentityResolver, log *slog.Logger) *Binary {
	return &Binary{rpc: caller, identity: identity, log: log}
}

// CastAssetUpload: POST /api/v1/streams/cast/{workspace_id}/assets (cast.style in
// the worker). Multipart "file" -> base64 RPC body plus the part's content type
// and filename.
func (b *Binary) CastAssetUpload(w http.ResponseWriter, r *http.Request) {
	identity, ok, err := b.identity(r)
	if err != nil {
		b.log.Error("identity resolution unavailable", "err", err)
		w.Header().Set("Retry-After", "1")
		writeDetail(w, http.StatusServiceUnavailable, "service unavailable")
		return
	}
	if !ok {
		writeDetail(w, http.StatusUnauthorized, "Not authenticated")
		return
	}

	release, ok := upload.Admit(w, r, maxUpload)
	if !ok {
		return
	}
	defer release()
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	if err := r.ParseMultipartForm(maxUpload); err != nil {
		writeDetail(w, http.StatusBadRequest, "invalid multipart form")
		return
	}
	f, hdr, err := r.FormFile("file")
	if err != nil {
		writeDetail(w, http.StatusBadRequest, "file is required")
		return
	}
	defer func() { _ = f.Close() }()
	body, err := upload.Body(map[string]any{
		"workspace_id": r.PathValue("workspace_id"),
		"identity":     identity,
		"content_type": hdr.Header.Get("Content-Type"),
		"filename":     hdr.Filename,
	}, "content_b64", upload.Base64Len(hdr.Size), func(out []byte) ([]byte, error) {
		return upload.AppendBase64(out, f)
	})
	if err != nil {
		writeDetail(w, http.StatusBadRequest, "failed to read file")
		return
	}
	b.relayJSON(w, r, "rpc.stream.cast_asset_upload", body, http.StatusCreated)
}

// relayJSON calls the RPC and relays the success envelope data as a JSON response.
func (b *Binary) relayJSON(w http.ResponseWriter, r *http.Request, queue string, body []byte, success int) {
	ctx, cancel := context.WithTimeout(r.Context(), binaryRPCTimeout)
	defer cancel()

	reply, err := b.rpc.Call(ctx, queue, body)
	if err != nil {
		if rpc.IsUnavailable(err) {
			b.log.Error("rpc unavailable", "queue", queue, "err", err)
			w.Header().Set("Retry-After", "1")
			writeDetail(w, http.StatusServiceUnavailable, "service unavailable")
			return
		}
		b.log.Error("rpc failed", "queue", queue, "err", err)
		writeDetail(w, http.StatusGatewayTimeout, "service timeout")
		return
	}

	var env rpc.Envelope
	if err := json.Unmarshal(reply, &env); err != nil {
		b.log.Error("invalid rpc envelope", "queue", queue, "err", err)
		writeDetail(w, http.StatusBadGateway, "invalid service response")
		return
	}
	if !env.OK {
		apierr.WriteEnvelopeError(w, env.Error)
		return
	}
	apierr.WriteOK(w, success, env)
}

func writeDetail(w http.ResponseWriter, status int, detail string) {
	apierr.WriteError(w, status, detail, "", nil)
}
