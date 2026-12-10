# Lead Hunter, hosted mode. Build:  docker build -t lead-hunter .
# Run:  docker run -p 3000:3000 -v lead-hunter-data:/app/lead_data --env-file .env.hosted lead-hunter
# All data (every workspace, the control database, tokens and media) is in /app/lead_data:
# keep it on a volume and back it up (see README, "Hosting").
FROM node:24-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ffmpeg fonts-dejavu-core ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt

COPY lead-hunter-dashboard/package.json lead-hunter-dashboard/package-lock.json lead-hunter-dashboard/
RUN cd lead-hunter-dashboard && npm ci

COPY . .
RUN cd lead-hunter-dashboard && npm run build && npm prune --omit=dev

ENV NODE_ENV=production \
    LEAD_HUNTER_MODE=hosted \
    LEAD_HUNTER_TRUST_PROXY=1 \
    SOCIAL_FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf \
    PORT=3000
VOLUME ["/app/lead_data"]
EXPOSE 3000
WORKDIR /app/lead-hunter-dashboard
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
RUN mkdir -p /app/lead_data && chown -R node:node /app/lead_data /app/lead-hunter-dashboard/.next
USER node
CMD ["npx", "next", "start", "-p", "3000"]
