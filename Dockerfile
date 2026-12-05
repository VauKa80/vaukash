# ==============================================================================
# Dockerfile for VauKash
# Lightweight, secure and zero external package dependencies (Python 3.12 Alpine)
# ==============================================================================

FROM python:3.12-alpine

# Set labels
LABEL maintainer="VauKash"
LABEL description="Smarte persönliche Finanzverwaltung im Docker Container"

# Set environment variables
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/vaukash.db

# Create application directory
WORKDIR /app

# Install system dependencies for cryptography, lxml, and FinTS
RUN apk add --no-cache gcc musl-dev libffi-dev libxml2-dev libxslt-dev

# Install python dependencies
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Create non-root user for security
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Create data directory with permissions
RUN mkdir -p /app/data && chown -R appuser:appgroup /app

# Copy application files
COPY --chown=appuser:appgroup backend/ /app/backend/
COPY --chown=appuser:appgroup static/ /app/static/
COPY --chown=appuser:appgroup samples/ /app/samples/
COPY --chown=appuser:appgroup main.py /app/main.py

# Switch to non-root user
USER appuser

# Expose web interface port
EXPOSE 8080

# Healthcheck
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8080/api/health').getcode() == 200" || exit 1

# Start server
CMD ["python", "main.py"]
