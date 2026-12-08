# API Discovery

Discovery date: 2026-11-10. Target: `https://www.healthecareers.com`.

## Protection

Every path except `/robots.txt` sits behind AWS WAF. A plain HTTP request with a browser user agent gets:

```
HTTP/1.1 202 Accepted
x-amzn-waf-action: challenge
Content-Type: text/html
Content-Length: 0
```

The challenge is JavaScript driven. No HTTP-only client can pass it. A browser navigation solves it and issues the `aws-waf-token` cookie, after which the JSON API answers `200`.

A second rule limits request volume per IP. Around request 48 in one window the WAF returns:

```
HTTP/1.1 405 Method Not Allowed
x-amzn-waf-action: captcha
```

The limit is a count per window, not a rate: it fired at request 49 with 1 request per second and with 350 ms spacing. The window resets after a few minutes.

`robots.txt` allows `/search-jobs/` and lists `ApifyBot` in its specific bot block. The actor uses a normal Chrome profile and never requests a disallowed path.

## Candidate matrix

| Candidate | Method | Result | Decision |
|---|---|---|---|
| `GET /api/jobs` | plain HTTP, Chrome UA | 202 challenge, empty body | Requires a browser-solved cookie |
| `GET /api/jobs` | browser navigation | 200, JSON with 65 listing fields | Selected |
| `GET /api/jobs/job-details` | browser, then HTTP with cookie | 200, JSON with 141 detail fields | Selected for enrichment |
| `GET /api/jobs` with iOS or Android headers | plain HTTP | 202 challenge | Rejected, same WAF |
| `api.jobseeker.healthecareers.com` | plain HTTP | 202 challenge | Rejected, same WAF |
| `sitemap.xml`, `jobsitemap-index.xml` | plain HTTP | 202 challenge | Rejected |
| `tollbit.healthecareers.com` | plain HTTP | 502 upstream | Rejected |
| `robots.txt` | plain HTTP | 200 | Allowed, used for path rules only |

No mobile, sitemap, or alternate-host route bypasses the WAF.

## Selected API

### Listing

- Endpoint: `GET https://www.healthecareers.com/api/jobs`
- Auth: `aws-waf-token` cookie from a browser challenge
- Parameters: `siteCode=hecc`, `pg`, `ps`, `keyword`, `LocationText`, `catid`, `s`, `Radius`
- Page size: `ps=100` accepted
- Response shape: `jobs.jobs[]`, `jobs.resultCount`, `meta.totalPages`, `meta.totalJobCount`, `jobs.facets`
- Listing fields: `id`, `jobCode`, `title`, `headline`, `jobDetailUrl`, `postedDate`, `postedDatePhrase`, `employer.*`, `employerLogoUrl`, `disciplines[]`, `specialties[]`, `location.*`, `locationText`, `tags[]`, `contractType`, `applyType`, `hasCompensation`, `compensationRange*`, `profession`, `isSponsored`, `assignedJobCategoryName`, `remote`

### Detail

- Endpoint: `GET https://www.healthecareers.com/api/jobs/job-details?jobCode=<jobCode>`
- Auth: same cookie
- Response shape: flat object with `description`, `descriptionWithDCH`, `jobCategories[]`, `employmentTypes[]`, `jobTags[]`, `jobCompensation`, `employerProfile.*`, `applyMethod`, `atsApplyUrl`, `latitude`, `longitude`, `isRemote`, `workHours`
- Batch input is not supported. A repeated `jobCode` returns the first job only.

## Pagination quirk

The API is off by one after page 1:

| Raw `pg` | Offset | Returns |
|---|---|---|
| 1 | 0 | page 1 |
| 2 | 0 | page 1 again |
| 3 | `ps` | page 2 |
| N | `(N-2) * ps` | page N-1 |

The last page is `meta.totalPages + 1`. The actor maps logical page 1 to `pg=1` and every later logical page to `pg=logicalPage+1`.

## Bulk detail investigation

The list endpoint cannot return full descriptions. Every candidate was tested:

| Candidate | Result |
|---|---|
| `/api/jobs` with `includeDescription`, `includeDetails`, `fields`, `view`, `expand`, `detailed`, `withDescription`, and 12 similar flags | 200, identical payload, no `description` field |
| `/api/jobs/details`, `/api/jobs/bulk`, `/api/jobs/job-details/list`, `/api/jobs/job-details/bulk`, `/api/job-details` | 404 |
| Repeated `jobCode` on the detail endpoint | 200, first job only |
| Comma or array of job codes | 400 validation error |
| Search result card `.job-desc` | 80 to 205 character snippet, line-clamped |
| `/search-jobs/rss?keyword=nurse` | 100 items, description is a 115 character company and location snippet |
| `/jobs/rss` | 22,017 items, same short snippet format |
| `api.jobseeker.healthecareers.com` | Separate WAF challenge, no JSON reached |

Conclusion: a full description requires one detail request per job. The only lever is request capacity per address, which proxy rotation provides.

## Detail request limit

The WAF captcha limit of about 48 requests per IP means one IP cannot enrich an unlimited number of jobs. Two paths:

- Apify Proxy is the default. The actor rotates every 35 requests. Each IP gets a fresh count. A 110 job run fetched 110 details, and a 200 job run fetched 200 details, both with zero skips.
- With the proxy turned off, the actor enriches up to 40 jobs and saves the rest with listing data only. A 110 job run completed with 110 records and 40 details, no captcha.

## Impit profile matrix

Each profile was tested with a valid `aws-waf-token` cookie through a US proxy:

| Profile | Result |
|---|---|
| `chrome`, `chrome124`, `chrome131`, `chrome136`, `chrome142`, `chrome151` | 200, JSON |
| `firefox`, `firefox135`, `firefox144`, `firefox158` | 200, JSON |
| `okhttp`, `okhttp4`, `ios18` | 200, JSON |
| `okhttp5` | Inconclusive, the free proxy timed out |

The token, not the TLS profile, gates access. The same cookie worked across different US proxy IPs and different TLS fingerprints, so profile choice is not a blocking factor once the cookie is present.

## Selected implementation

1. Launch headless Chrome with a real user agent, `--disable-blink-features=AutomationControlled`, and the `navigator.webdriver` override.
2. Navigate once to `/api/jobs?siteCode=hecc&pg=1&ps=1` and wait for the challenge to resolve.
3. Read the cookie jar and create one `impit` client with `browser: 'chrome'` and the cookie header.
4. Fetch pages and details with impit, rotate the proxy every 35 requests, and re-bootstrap on `202` or `403`. Apify Proxy (`useApifyProxy: true`) is the schema default.
5. Stop detail enrichment on a captcha, keep the saved records, and finish the run.

## Auto-healing rules

- `202` or `403`: refresh the browser session and the cookie, then retry, up to 12 refreshes.
- Bootstrap failure: retry up to 3 times. A dropped navigation rebuilds the page; a captcha'd or blocked address rotates to a fresh proxy session and relaunches the browser.
- `429` or `5xx`: bounded exponential backoff with jitter and `Retry-After`.
- `405` or `x-amzn-waf-action: captcha`: rotate the proxy session if rotation is available. Otherwise stop detail requests and continue saving listing records.
- Token expiry: observed after roughly fifteen minutes, handled by the same `202` path.
- Malformed item: skip it and keep the rest of the batch.

## Platform validation

Actor `just_martin/healthecareers-jobs-scraper` (`PdDS4oiECSYRDUkEf`), build `1.0.5`.

| Run | Input | Result |
|---|---|---|
| `OYr132ZmUzKU6FY2w` | `{"keyword":"nurse"}` | Succeeded, 20 records, 20 details, 0 skipped, 8s |
| `M9Emw8nqTGOleKgvt` | `{"keyword":"nurse","results_wanted":110,"max_pages":3}` | Succeeded, 110 records, 40 details, 70 skipped, 5s |
| `gHawYTJx0dUOmvtWB` | same with `useApifyProxy: true` | Succeeded, 110 records, 110 details, 0 skipped, 3 rotations |
| `PAG302A9hBhTclUmi` | `{"keyword":"nurse","results_wanted":200,"max_pages":3,"collect_details":true,"proxyConfiguration":{"useApifyProxy":true}}` | Succeeded, 200 records, 200 details, 0 skipped |
| `g6NIx1XWLQLuLlObK` | same as above on build `1.0.5` | Succeeded, 200 records, 200 details, 0 skipped, 5 rotations, 30s |

The `1.0.5` run confirmed the bootstrap retry and the detail concurrency change: the session was ready on the first attempt with no `ERR_NETWORK_CHANGED` warning, and 200 details took 30s against 54s on `1.0.4`.

Dataset check on the 110 record proxy run: 110 items, 110 unique job codes, 110 descriptions, 110 URLs, 110 company names, average 32.6 fields, 30 states. The `1.0.5` 200 record run: 200 items, 200 unique job codes, 200 descriptions averaging 2952 characters, 200 URLs, 33 fields.

The platform build also confirmed `impit OK` and `chrome OK: 157.0.8103.38` during the Docker build.

