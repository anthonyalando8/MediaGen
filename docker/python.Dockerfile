# syntax=docker/dockerfile:1
# apps/python — FastAPI scene-generation service.
#
# Code, config.yaml, prompts/, data/, and the Kokoro/whisper model files are
# NOT copied into the image — they're bind-mounted by docker-compose (see
# root docker-compose.yml). The model files (kokoro-v1.0.onnx,
# voices-v1.0.bin, ~350MB combined) are gitignored/local-only and would
# bloat the image + invalidate the build cache on every change, so they
# always come from the host, in both dev and prod.
#
# Installs the Ollama CLI so src/llm.py's `subprocess.check_output(["ollama",
# "run", ...])` has a binary to call. OLLAMA_HOST (set in docker-compose)
# points it at the HOST's Ollama daemon instead of expecting one inside this
# container — this image does not run an Ollama daemon itself.
FROM python:3.11-slim AS base
# The Ollama install script's own curl calls (fetching its ~100s-of-MB Linux
# binary) have no --max-time/--retry of their own — on a stalled/degraded
# connection they can hang indefinitely with zero output, unlike the pip
# install below (which already uses --timeout/--retries for the same class
# of risk). `timeout 300` + a 3-attempt retry loop bounds each attempt to 5
# minutes and fails the build loudly instead of hanging for hours.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates zstd \
    && ok=0 \
    && for i in 1 2 3; do \
         if timeout 300 sh -c 'curl -fsSL https://ollama.com/install.sh | sh'; then ok=1; break; fi; \
         echo "[ollama install] attempt $i failed or timed out after 300s, retrying in 5s..." >&2; \
         sleep 5; \
       done \
    && [ "$ok" = 1 ] || { echo "[ollama install] failed after 3 attempts" >&2; exit 1; } \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/python

FROM base AS deps
COPY apps/python/requirements.txt ./requirements.txt
# --mount=type=cache persists downloaded wheels across build attempts (a
# cache mount survives even when the RUN step itself fails), and
# --timeout/--retries ride out slow/flaky connections instead of dying on
# one stalled read mid-download of a large wheel (torch, whisper, etc).
#
# torch is installed first from PyTorch's CPU-only wheel index: plain
# `pip install torch` resolves the full CUDA build (~2GB of nvidia-*
# packages) even though this container has no GPU and whisper/kokoro run
# CPU-only here. Installing the CPU wheel up front means the later
# `-r requirements.txt` (which pulls torch in transitively via
# openai-whisper) finds it already satisfied and skips the CUDA download.
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --timeout=120 --retries=10 torch --index-url https://download.pytorch.org/whl/cpu \
    && pip install --timeout=120 --retries=10 -r requirements.txt

FROM deps AS dev
EXPOSE 8000
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000", "--reload", "--app-dir", "src"]

FROM deps AS prod
EXPOSE 8000
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000", "--app-dir", "src"]
