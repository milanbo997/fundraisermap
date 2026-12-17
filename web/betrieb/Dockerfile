# Dorvomap als Web-App: Server und das unsichtbare Browser-Fenster in einem Behälter.
# Das Grundbild bringt Node.js und genau den Chromium mit, der zu Playwright 1.66.0 gehört
# (dieselbe Version steht in web/package.json – beide gemeinsam ändern).
FROM mcr.microsoft.com/playwright:v1.66.0-noble

ENV NODE_ENV=production
WORKDIR /app

# zuerst nur die Paketlisten: diese Schicht wird nur neu gebaut, wenn sich die Abhängigkeiten ändern
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY web/package.json web/package-lock.json web/
RUN npm ci --prefix web --omit=dev --ignore-scripts && npm cache clean --force

COPY src src
COPY web/server web/server
COPY web/public web/public

# nicht als root: der Browser öffnet hochgeladene Bilder
USER pwuser
ENV DORVOMAP_DATA=/daten PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8080/api/gesund').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "web/server/main.mjs"]
