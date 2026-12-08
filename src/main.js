import { Actor, log } from 'apify';
import { Impit } from 'impit';
import { chromium } from 'playwright-core';

const BASE_URL = 'https://www.healthecareers.com';
const LIST_PATH = '/api/jobs';
const DETAIL_PATH = '/api/jobs/job-details';
const SITE_CODE = 'hecc';
const PAGE_SIZE = 100;
const DETAIL_CONCURRENCY = 5;
const MAX_REQUEST_ATTEMPTS = 4;
const MAX_BOOTSTRAP_ATTEMPTS = 3;
const MAX_SESSION_REFRESHES = 12;
const PROXY_ROTATION_BUDGET = 35;
const DETAIL_BUDGET_WITHOUT_PROXY = 40;
const REQUEST_TIMEOUT_MS = 30000;
const CHALLENGE_TIMEOUT_MS = 45000;

function toPositiveInt(value, fallback) {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function sleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

// Playwright and impit errors carry a multi-line "Call log"; only the first line is useful.
function firstLine(message) {
    return String(message || '').split('\n')[0].trim();
}

function stripHtml(html) {
    if (typeof html !== 'string' || html.trim() === '') return undefined;
    const decoded = html
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
    const text = decoded
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return text || undefined;
}

function uniqueStrings(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
        if (typeof value !== 'string') continue;
        const trimmed = value.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

function toAbsoluteUrl(value) {
    if (!value) return undefined;
    try {
        return new URL(value, BASE_URL).href;
    } catch {
        return undefined;
    }
}

function cleanValue(value) {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed === '' ? undefined : trimmed;
    }
    if (Array.isArray(value)) {
        const cleaned = value.map(cleanValue).filter((item) => item !== undefined);
        return cleaned.length ? cleaned : undefined;
    }
    if (typeof value === 'object') {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            const cleaned = cleanValue(item);
            if (cleaned !== undefined) result[key] = cleaned;
        }
        return Object.keys(result).length ? result : undefined;
    }
    return value;
}

function isHealthecareersHost(hostname) {
    return hostname === 'healthecareers.com' || hostname.endsWith('.healthecareers.com');
}

function parseSearchUrl(candidates) {
    for (const raw of candidates) {
        const value = normalizeText(raw);
        if (!value) continue;
        let url;
        try {
            url = new URL(value);
        } catch {
            continue;
        }
        if (!isHealthecareersHost(url.hostname)) continue;
        const pathKeyword = url.pathname.match(/\/search-jobs\/([^/?#]+)/i)?.[1];
        return {
            keyword: normalizeText(url.searchParams.get('keyword'))
                || normalizeText(url.searchParams.get('profession'))
                || (pathKeyword ? normalizeText(decodeURIComponent(pathKeyword)) : ''),
            location: normalizeText(url.searchParams.get('LocationText'))
                || normalizeText(url.searchParams.get('locationText'))
                || normalizeText(url.searchParams.get('location')),
            category: normalizeText(url.searchParams.get('catid')),
            page: toPositiveInt(url.searchParams.get('pg') || url.searchParams.get('page'), 1),
            sort: normalizeText(url.searchParams.get('s')),
            radius: normalizeText(url.searchParams.get('Radius')) || normalizeText(url.searchParams.get('Search_Radius')),
        };
    }
    return {};
}

function toUrlString(item) {
    if (typeof item === 'string') return item;
    return normalizeText(item?.url);
}

function buildCookieHeader(cookies) {
    const values = new Map();
    for (const cookie of cookies) {
        if (!cookie?.name || cookie.value === undefined) continue;
        values.set(cookie.name, cookie.value);
    }
    return [...values.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function playwrightProxy(proxyUrl) {
    if (!proxyUrl) return undefined;
    try {
        const url = new URL(proxyUrl);
        const proxy = { server: `${url.protocol}//${url.host}` };
        if (url.username) proxy.username = decodeURIComponent(url.username);
        if (url.password) proxy.password = decodeURIComponent(url.password);
        return proxy;
    } catch {
        return undefined;
    }
}

function userAgentFor(browserVersion) {
    const major = String(browserVersion || '0').split('.')[0];
    let platform = 'X11; Linux x86_64';
    if (process.platform === 'win32') platform = 'Windows NT 10.0; Win64; x64';
    else if (process.platform === 'darwin') platform = 'Macintosh; Intel Mac OS X 10_15_7';
    return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function isRetryableStatus(status) {
    return status === 429 || status >= 500;
}

function retryDelayMs(attempt, headers) {
    const retryAfter = headers?.get?.('retry-after');
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 30000);
        const timestamp = Date.parse(retryAfter);
        if (Number.isFinite(timestamp)) return Math.min(Math.max(timestamp - Date.now(), 0), 30000);
    }
    return Math.min(1000 * 2 ** attempt + Math.floor(Math.random() * 500), 15000);
}

function extractTagNames(listing, details) {
    return uniqueStrings([
        ...(Array.isArray(listing?.tags) ? listing.tags.map((tag) => tag?.name) : []),
        ...(Array.isArray(details?.jobTags) ? details.jobTags.map((tag) => tag?.tagName) : []),
    ]);
}

function extractDisciplineNames(listing) {
    return uniqueStrings(Array.isArray(listing?.disciplines) ? listing.disciplines.map((item) => item?.name) : []);
}

function extractSpecialtyNames(listing) {
    return uniqueStrings(Array.isArray(listing?.specialties)
        ? listing.specialties.map((item) => (typeof item === 'string' ? item : item?.name))
        : []);
}

function extractEmploymentTypes(details) {
    return uniqueStrings(Array.isArray(details?.employmentTypes) ? details.employmentTypes.map((item) => item?.name) : []);
}

function extractImageUrls(listing, details) {
    return uniqueStrings([
        listing?.employerLogoUrl,
        details?.employerLogoUrl,
        details?.employerProfile?.logo?.url,
        details?.employerProfile?.enhancedJobPosting?.banner?.url,
        ...(Array.isArray(details?.associationLogos) ? details.associationLogos.map((logo) => logo?.url) : []),
    ]);
}

function buildRecord(listing, details) {
    const jobCode = details?.jobCode ?? listing?.jobCode;
    const descriptionHtml = details?.description || details?.descriptionWithDCH;
    const compensationMin = details?.jobCompensation?.compensationRangeMin ?? listing?.compensationRangeMin;
    const compensationMax = details?.jobCompensation?.compensationRangeMax ?? listing?.compensationRangeMax;
    const compensationUnit = details?.jobCompensation?.compensationRangeUnit ?? listing?.compensationRangeUnit;

    return cleanValue({
        id: details?.id || listing?.id,
        jobCode: jobCode !== undefined && jobCode !== null ? String(jobCode) : undefined,
        title: details?.title || listing?.title,
        headline: details?.headline || listing?.headline,
        url: toAbsoluteUrl(listing?.jobDetailUrl || details?.staticSearchUrl || listing?.jobDetailUrlRelative),
        postedDate: details?.postedDate || listing?.postedDate,
        postedDatePhrase: listing?.postedDatePhrase,

        companyId: listing?.employer?.id || details?.employer?.id,
        companyName: listing?.employerDisplayName || details?.employerDisplayName || listing?.employer?.name,
        companyProfileUrl: toAbsoluteUrl(details?.employerProfileUrl),

        locationText: listing?.locationText || details?.locationText || listing?.location?.description,
        city: listing?.location?.city || details?.city,
        state: listing?.location?.stateCode || details?.state,
        countryCode: listing?.location?.countryCode || details?.countryCode2 || details?.countryCode,
        latitude: listing?.location?.latitude ?? details?.latitude,
        longitude: listing?.location?.longitude ?? details?.longitude,

        profession: listing?.profession,
        category: listing?.assignedJobCategoryName,
        employmentTypes: extractEmploymentTypes(details),
        disciplines: extractDisciplineNames(listing),
        specialties: extractSpecialtyNames(listing),
        tags: extractTagNames(listing, details),

        applyType: listing?.applyType,
        applyMethod: details?.applyMethod?.name,
        contractType: listing?.contractType || details?.contractType,
        isRemote: listing?.remote ?? details?.isRemote,
        isSponsored: listing?.isSponsored,

        hasCompensation: Boolean(listing?.hasCompensation) || Number(compensationMin) > 0 || Number(compensationMax) > 0,
        compensationMin,
        compensationMax,
        compensationUnit,

        descriptionText: stripHtml(descriptionHtml),
        imageUrls: extractImageUrls(listing, details),
        source: 'healthecareers',
    });
}

function buildListUrl({ page, keyword, location, category, sort, radius }) {
    const url = new URL(LIST_PATH, BASE_URL);
    url.searchParams.set('siteCode', SITE_CODE);
    url.searchParams.set('pg', String(page));
    url.searchParams.set('ps', String(PAGE_SIZE));
    if (keyword) url.searchParams.set('keyword', keyword);
    if (location) url.searchParams.set('LocationText', location);
    if (category) url.searchParams.set('catid', category);
    if (sort) url.searchParams.set('s', sort);
    if (radius) url.searchParams.set('Radius', radius);
    return url.href;
}

// The API returns page 1 for pg=1 and pg=2, then offsets by ps from pg=3.
// Logical page 1 maps to pg=1 and every later page maps to pg=logicalPage+1.
function apiPageFor(logicalPage) {
    return logicalPage === 1 ? 1 : logicalPage + 1;
}

function detailUrl(jobCode) {
    return `${BASE_URL}${DETAIL_PATH}?jobCode=${encodeURIComponent(String(jobCode))}`;
}

function chunk(items, size) {
    const batches = [];
    for (let index = 0; index < items.length; index += size) {
        batches.push(items.slice(index, index + size));
    }
    return batches;
}

async function createProxyConfiguration(proxyInput) {
    if (!proxyInput || typeof proxyInput !== 'object') return undefined;
    const hasCustomUrls = Array.isArray(proxyInput.proxyUrls) && proxyInput.proxyUrls.length > 0;
    const useApifyProxy = Boolean(proxyInput.useApifyProxy);
    if (useApifyProxy && !Actor.isAtHome()) {
        log.warning('Apify Proxy is only available on the Apify platform. Continuing without Apify Proxy.');
        if (!hasCustomUrls) return undefined;
    }
    if (!hasCustomUrls && !useApifyProxy) return undefined;
    return Actor.createProxyConfiguration(proxyInput);
}

async function run() {
    const input = (await Actor.getInput()) || {};

    const urlCandidates = [
        input.startUrl,
        input.start_url,
        input.url,
        ...(Array.isArray(input.startUrls) ? input.startUrls.map(toUrlString) : []),
    ];
    const parsedFromUrl = parseSearchUrl(urlCandidates);
    const hasUrl = Object.keys(parsedFromUrl).length > 0;

    // A supplied URL is the whole search. Keyword and location are never added to it.
    let keyword = hasUrl ? parsedFromUrl.keyword : normalizeText(input.keyword);
    const location = hasUrl ? parsedFromUrl.location : normalizeText(input.location);
    const category = hasUrl ? parsedFromUrl.category : normalizeText(input.category);
    // Mirrors the schema default when the caller supplied no search mode at all.
    if (!hasUrl && !keyword && !location && !category) keyword = 'nurse';
    const sort = normalizeText(input.s || input.sort) || parsedFromUrl.sort || '';
    const radius = normalizeText(input.Radius || input.Search_Radius) || parsedFromUrl.radius || '';
    const requestedPage = toPositiveInt(input.pg, parsedFromUrl.page || 1);
    const startLogicalPage = requestedPage <= 2 ? 1 : requestedPage - 1;

    const resultsWanted = toPositiveInt(input.results_wanted, 20);
    const maxPages = toPositiveInt(input.max_pages, 20);
    const collectDetails = input.collect_details !== false;

    const proxyConfiguration = await createProxyConfiguration(input.proxyConfiguration);
    const customProxyUrls = Array.isArray(input.proxyConfiguration?.proxyUrls) ? input.proxyConfiguration.proxyUrls.length : 0;
    const canRotateProxy = Boolean(proxyConfiguration) && (Boolean(input.proxyConfiguration?.useApifyProxy) || customProxyUrls > 1);
    let proxySession = 0;
    let currentProxyUrl = proxyConfiguration ? await proxyConfiguration.newUrl(`hc_${Date.now().toString(36)}`) : undefined;

    log.info(`Start run | mode=${hasUrl ? 'url' : 'search'} | keyword=${keyword || '-'} | location=${location || '-'} | limit=${resultsWanted}`);

    let browser;
    let browserProxyUrl;
    let context;
    let page;
    let client;
    let cookieHeader = '';
    let sessionRefreshes = 0;
    let requestsOnProxy = 0;
    let detailRequests = 0;
    let detailBudgetReached = false;
    let detailsBlocked = false;
    let wafCaptcha = false;
    let rotating = null;

    function createClient(cookieValue) {
        return new Impit({
            browser: 'chrome',
            ...(currentProxyUrl ? { proxyUrl: currentProxyUrl } : {}),
            timeout: REQUEST_TIMEOUT_MS,
            headers: { cookie: cookieValue },
        });
    }

    async function rotateProxyIfNeeded() {
        if (!canRotateProxy || !proxyConfiguration || requestsOnProxy < PROXY_ROTATION_BUDGET) return;
        if (rotating) {
            await rotating;
            return;
        }
        rotating = rotateProxySession();
        try {
            await rotating;
        } finally {
            rotating = null;
        }
    }

    function isWafCaptcha(status, headers) {
        return status === 405 || /captcha/i.test(headers?.get?.('x-amzn-waf-action') || '');
    }

    function contextOptions() {
        return {
            userAgent: userAgentFor(browser.version()),
            locale: 'en-US',
            timezoneId: 'America/New_York',
            viewport: { width: 1366, height: 768 },
            deviceScaleFactor: 1,
            extraHTTPHeaders: { 'accept-language': 'en-US,en;q=0.9' },
        };
    }

    async function ensureBrowser() {
        if (browser) return;
        const proxy = playwrightProxy(currentProxyUrl);
        const launchOptions = {
            headless: true,
            args: [
                '--disable-blink-features=AutomationControlled',
                '--no-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--window-size=1366,768',
            ],
            ignoreDefaultArgs: ['--enable-automation'],
        };
        if (proxy) launchOptions.proxy = proxy;
        try {
            browser = await chromium.launch({ ...launchOptions, channel: 'chrome' });
        } catch (error) {
            log.debug(`System Chrome unavailable (${firstLine(error.message)}). Using the bundled Chromium build.`);
            browser = await chromium.launch(launchOptions);
        }
        log.debug(`Browser ready | ${browser.version()}`);
        browserProxyUrl = currentProxyUrl;
    }

    async function createContext() {
        context = await browser.newContext(contextOptions());
        await context.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        });
        page = await context.newPage();
        page.setDefaultTimeout(60000);
    }

    async function resetPage() {
        if (context) await context.close().catch(() => {});
        context = undefined;
        page = undefined;
        await ensureBrowser();
        await createContext();
    }

    // A browser bound to a replaced proxy session cannot retry past a blocked address.
    async function reopenBrowserOnCurrentProxy() {
        if (browser) await browser.close().catch(() => {});
        browser = undefined;
        context = undefined;
        page = undefined;
        await ensureBrowser();
    }

    async function rotateProxySession(reason) {
        proxySession += 1;
        currentProxyUrl = await proxyConfiguration.newUrl(`hc_${Date.now().toString(36)}_${proxySession}`);
        client = createClient(cookieHeader);
        requestsOnProxy = 0;
        log.debug(`Rotated proxy session ${proxySession}${reason ? ` | ${reason}` : ''}`);
    }

    // A new proxy tunnel can drop the first navigation with ERR_NETWORK_CHANGED,
    // so retry the same page before tearing anything down.
    async function navigate(url) {
        let lastError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
                return;
            } catch (error) {
                lastError = error;
                if (!/net::ERR_(NETWORK_CHANGED|CONNECTION|TIMED_OUT|ABORTED|EMPTY_RESPONSE)/i.test(String(error.message))) {
                    throw error;
                }
                log.debug(`Navigation attempt ${attempt + 1}: ${firstLine(error.message)}`);
                if (attempt < 2) await sleep(400 * (attempt + 1));
            }
        }
        throw lastError;
    }

    async function waitForJsonPage(timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            try {
                const text = await page.evaluate(() => document.body?.innerText || '');
                if (text.trim().startsWith('{') && text.length > 2) return text;
                if (/captcha|verify you are (a )?human/i.test(text)) {
                    throw new Error('the site answered with a captcha challenge');
                }
                if (/403 Forbidden|Access Denied/i.test(text)) {
                    throw new Error('the site answered with 403 Forbidden');
                }
            } catch (error) {
                // Navigation during the challenge destroys the execution context; keep polling.
                if (/captcha|403 Forbidden/i.test(String(error.message))) throw error;
            }
            await sleep(1000);
        }
        return '';
    }

    async function refreshSession() {
        if (sessionRefreshes >= MAX_SESSION_REFRESHES) {
            throw new Error(`Session refresh limit (${MAX_SESSION_REFRESHES}) reached`);
        }
        sessionRefreshes += 1;
        if (canRotateProxy && browser && browserProxyUrl !== currentProxyUrl) {
            log.debug('Reopening the browser on the current proxy session');
            await reopenBrowserOnCurrentProxy();
        }

        for (let attempt = 0; attempt < MAX_BOOTSTRAP_ATTEMPTS; attempt += 1) {
            await ensureBrowser();
            if (!context) await createContext();
            try {
                const bootstrapUrl = `${BASE_URL}${LIST_PATH}?siteCode=${SITE_CODE}&pg=1&ps=1&_=${Date.now()}`;
                await navigate(bootstrapUrl);
                const json = await waitForJsonPage(CHALLENGE_TIMEOUT_MS);
                if (!json) throw new Error('challenge did not resolve');

                const issueCookieHeader = buildCookieHeader(await context.cookies());
                if (!issueCookieHeader) throw new Error('no cookies issued');

                cookieHeader = issueCookieHeader;
                client = createClient(cookieHeader);
                requestsOnProxy = 0;
                log.debug(`Session ready | refresh=${sessionRefreshes}`);
                return;
            } catch (error) {
                log.debug(`Session bootstrap attempt ${attempt + 1} failed: ${firstLine(error.message)}`);
                if (attempt + 1 >= MAX_BOOTSTRAP_ATTEMPTS) break;
                // A dropped connection clears on a fresh page; a captcha'd address only clears on a fresh proxy session.
                const transient = /net::ERR_|Target closed|Execution context was destroyed/i.test(String(error.message));
                if (!transient && canRotateProxy && proxyConfiguration) {
                    await rotateProxySession('session bootstrap');
                    await reopenBrowserOnCurrentProxy();
                } else {
                    await resetPage();
                }
            }
        }
        throw new Error('Could not establish a Healthecareers session');
    }

    async function fetchJsonViaBrowser(url) {
        if (!page) return null;
        try {
            // The in-page fetch inherits the page origin; an about:blank page cannot reach the API.
            if (!page.url().startsWith(BASE_URL)) {
                await navigate(url);
            }
            const result = await page.evaluate(async (target) => {
                const response = await fetch(target, { headers: { accept: 'application/json' } });
                return { status: response.status, body: await response.text() };
            }, url);
            if (result.status === 200 && result.body.trim().startsWith('{')) return JSON.parse(result.body);
            log.debug(`Browser fallback returned HTTP ${result.status}`);
        } catch (error) {
            log.debug(`Browser fallback failed: ${firstLine(error.message)}`);
        }
        return null;
    }

    async function fetchJson(url, { kind = 'list' } = {}) {
        for (let attempt = 0; attempt < MAX_REQUEST_ATTEMPTS; attempt += 1) {
            try {
                await rotateProxyIfNeeded();
                requestsOnProxy += 1;
                const response = await client.fetch(url, {
                    headers: { accept: 'application/json', referer: `${BASE_URL}/search-jobs/` },
                });
                const text = await response.text();
                const { status } = response;

                if (status === 200 && text.trim().startsWith('{')) return JSON.parse(text);

                if (isWafCaptcha(status, response.headers)) {
                    if (canRotateProxy) {
                        log.debug('Site challenge; retrying from another address');
                        requestsOnProxy = PROXY_ROTATION_BUDGET;
                        await rotateProxyIfNeeded();
                        continue;
                    }
                    log.warning(`The site asked for a captcha during ${kind} requests; stopping them for this run`);
                    if (kind === 'detail') detailsBlocked = true;
                    wafCaptcha = true;
                    return null;
                }

                // 202 and 403 are how the AWS WAF challenge and block surface for this API.
                if (status === 202 || status === 403) {
                    log.debug(`Site challenge response ${status}; refreshing session`);
                    try {
                        await refreshSession();
                    } catch (error) {
                        log.debug(`Session refresh failed: ${firstLine(error.message)}`);
                        wafCaptcha = true;
                        return null;
                    }
                    continue;
                }

                if (isRetryableStatus(status)) {
                    const delay = retryDelayMs(attempt, response.headers);
                    log.debug(`HTTP ${status}; retrying in ${Math.round(delay / 1000)}s`);
                    await sleep(delay);
                    continue;
                }

                log.debug(`Request rejected with HTTP ${status}`);
                return null;
            } catch (error) {
                const delay = retryDelayMs(attempt);
                log.debug(`Request error (${firstLine(error.message)}); retrying in ${Math.round(delay / 1000)}s`);
                await sleep(delay);
            }
        }
        return fetchJsonViaBrowser(url);
    }

    async function fetchDetails(jobCode) {
        if (!collectDetails || detailsBlocked || detailBudgetReached || !jobCode) return undefined;
        // About 48 requests per address per rate window trigger a captcha, so stop before it.
        if (!canRotateProxy && detailRequests >= DETAIL_BUDGET_WITHOUT_PROXY) {
            detailBudgetReached = true;
            log.warning(`Description budget (${DETAIL_BUDGET_WITHOUT_PROXY}) reached; remaining jobs are saved with listing data only`);
            return undefined;
        }
        detailRequests += 1;
        return fetchJson(detailUrl(jobCode), { kind: 'detail' });
    }

    let saved = 0;
    let scanned = 0;
    let pagesProcessed = 0;
    let detailsFetched = 0;
    let stopReason = 'max_pages';
    let logicalPage = startLogicalPage;
    const seenKeys = new Set();

    try {
        await refreshSession();

        while (pagesProcessed < maxPages && saved < resultsWanted) {
            const listUrl = buildListUrl({ page: apiPageFor(logicalPage), keyword, location, category, sort, radius });
            const payload = await fetchJson(listUrl);
            if (!payload) {
                stopReason = wafCaptcha ? 'waf_captcha' : 'request_failed';
                break;
            }

            const pageJobs = payload?.jobs?.jobs;
            if (!Array.isArray(pageJobs)) {
                log.warning(`Unexpected list response. Top-level keys: ${Object.keys(payload).join(', ') || 'none'}`);
                stopReason = 'unexpected_response';
                break;
            }
            if (pageJobs.length === 0) {
                stopReason = 'no_results';
                break;
            }

            pagesProcessed += 1;
            scanned += pageJobs.length;
            const totalPages = toPositiveInt(payload?.meta?.totalPages, undefined);
            const remaining = resultsWanted - saved;
            const selected = pageJobs.slice(0, remaining);

            const records = [];
            for (const batch of chunk(selected, DETAIL_CONCURRENCY)) {
                const enriched = await Promise.all(batch.map(async (listing) => {
                    const details = await fetchDetails(listing?.jobCode);
                    try {
                        return { record: buildRecord(listing, details), hasDetails: Boolean(details) };
                    } catch (error) {
                        log.warning(`Skipped a malformed listing: ${error.message}`);
                        return null;
                    }
                }));

                for (const item of enriched) {
                    if (!item) continue;
                    if (item.hasDetails) detailsFetched += 1;
                    const { record } = item;
                    const key = String(record.id || record.jobCode || record.url || '');
                    if (key && seenKeys.has(key)) continue;
                    if (key) seenKeys.add(key);
                    records.push(record);
                }
            }

            if (records.length > 0) {
                await Actor.pushData(records);
                saved += records.length;
                log.info(`Saved ${records.length} jobs | total ${saved}/${resultsWanted} | page ${logicalPage}`);
            }

            if (saved >= resultsWanted) {
                stopReason = 'results_wanted';
                break;
            }
            if (totalPages && logicalPage >= totalPages) {
                stopReason = 'last_page';
                break;
            }
            if (pageJobs.length < PAGE_SIZE) {
                stopReason = 'last_page';
                break;
            }
            logicalPage += 1;
        }
    } finally {
        if (browser) await browser.close().catch(() => {});
    }

    log.info(`Done | saved=${saved} | pages=${pagesProcessed} | scanned=${scanned} | details=${detailsFetched} | details_skipped=${saved - detailsFetched} | stop=${stopReason}`);

    // A block or transport failure with nothing saved is a failed run, not an empty result.
    if (saved === 0 && stopReason !== 'no_results') {
        throw new Error(`No jobs saved (stop reason: ${stopReason})`);
    }
}

await Actor.init();

try {
    await run();
} catch (error) {
    log.error(`Run failed: ${firstLine(error.message)}`, { stack: error.stack });
    await Actor.exit({ exitCode: 1 });
}

await Actor.exit();
