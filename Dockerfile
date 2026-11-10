FROM apify/actor-node-playwright-chrome:22-1.65.0-slim

COPY --chown=myuser:myuser package*.json ./

RUN npm --quiet set progress=false \
    && npm install --omit=dev \
    && node -e "import('impit').then((m) => console.log('impit OK:', Object.keys(m).length))" \
    && node -e "import('playwright-core').then(async (m) => { const b = await m.chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] }); console.log('chrome OK:', b.version()); await b.close(); })" \
    && echo "Installed NPM packages:" \
    && (npm list --omit=dev --all || true) \
    && echo "Node.js version:" \
    && node --version \
    && echo "NPM version:" \
    && npm --version \
    && rm -rf ~/.npm

COPY --chown=myuser:myuser . ./

ENV APIFY_LOG_LEVEL=INFO

CMD npm start --silent
