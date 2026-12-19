FROM python:3.11-slim

# Prevent Python from writing .pyc and buffer stdout
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    # Ultralytics must not pip-install packages at runtime (it tries pi-heif for any file Pillow cannot open)
    YOLO_AUTOINSTALL=false \
    MODELS_DIR=/app/models \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app

# Install system dependencies for OpenCV, FFmpeg, and media operations
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    curl \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies from the single root pyproject.toml + uv.lock
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-cache

# Copy source code and local model weights (pods run completely offline)
COPY engine/src/ /app/src/
COPY engine/models/ /app/models/

# Create non-root user (uid 10001) and configure directory permissions for Kubernetes securityContext
RUN useradd -u 10001 -m -s /bin/bash appuser && \
    mkdir -p /tmp/Ultralytics /home/appuser/.config /home/appuser/.cache && \
    chown -R appuser:appuser /app /tmp /home/appuser

# Run as non-root user (uid 10001)
USER 10001

# Default entrypoint
CMD ["python", "-m", "src.main"]
