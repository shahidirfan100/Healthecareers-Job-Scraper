## What does Healthecareers Jobs Scraper do?

Healthecareers is a US healthcare job board. This Actor collects its job listings into one dataset: give it a keyword and location, or a Healthecareers search URL, and it saves one record per job with the title, employer, location, classification, pay range, apply details, and the full description as plain text. Recruiters, healthcare market researchers, and employer-tracking teams use the output to fill a CRM or ATS, compare hiring volume across states and specialties, or feed a job board of their own.

## Why use Healthecareers Jobs Scraper?

Reading Healthecareers search results by hand means paging through the board and copying each posting separately. This Actor walks the result pages and the detail pages, then writes one flat record per job.

- Returns the full posting as plain text, plus listing fields the search page does not show, such as latitude, longitude, logo and banner URLs, and the employer profile link.
- Removes duplicates by job id, job code, and URL inside a run, so overlapping searches do not repeat a job.
- Stops at whichever comes first, `results_wanted` saved jobs or `max_pages` pages read, so a run keeps to the volume you set.
- Keeps a stable `jobCode` and `id` on each record, which lets you match repeat runs and spot reposted roles.
- Accepts a Healthecareers search URL and reproduces that search, including category, sort order, and radius when the URL carries them.
- Omits fields with no value instead of writing empty strings, and converts HTML descriptions to readable text.

## How do you run Healthecareers Jobs Scraper?

1. Open the Actor in Apify Console.
2. Keep the Keyword at `nurse` or enter your own, for example `physical therapist`.
3. Optionally fill Location with a city, state, or region.
4. Set Maximum number of jobs. The default is 20.
5. Start the run and open the Output tab. The Overview table shows job title, company, location, posted age, profession, and URL; the full records are in the dataset.

The smallest input that does something useful:

```json
{
  "keyword": "nurse"
}
```

With the default settings that run saves 20 nurse jobs with full descriptions.

## What data does it return?

One record per job vacancy, written to the default dataset. A record can hold 34 fields, and any field the source does not supply is left out. Descriptions are plain text, not HTML, and the source timestamps are passed through unchanged.

| Field | Type | What it holds |
|---|---|---|
| `id` | String | Listing identifier. |
| `jobCode` | String | Numeric job code from Healthecareers. |
| `title` | String | Job title. |
| `headline` | String | Short summary from the listing. |
| `url` | String | Canonical job URL. |
| `postedDate` | String | Posting timestamp as the source returns it. |
| `postedDatePhrase` | String | Relative posting age, for example `1 week ago`. |
| `companyId` | String | Employer identifier. |
| `companyName` | String | Employer name. |
| `companyProfileUrl` | String | Employer profile page when one exists. |
| `locationText` | String | Display location, for example `Chico, California`. |
| `city` | String | Job city. |
| `state` | String | State code. |
| `countryCode` | String | Country code, `USA` for US jobs. |
| `latitude` | Number | Latitude. |
| `longitude` | Number | Longitude. |
| `profession` | String | Profession group, for example `Nurse Practitioner (NP)`. |
| `category` | String | Assigned job category. |
| `employmentTypes` | Array | Labels such as `Full-Time` when the employer supplies them. |
| `disciplines` | Array | Discipline names. |
| `specialties` | Array | Specialty names. |
| `tags` | Array | Benefit and tag names without the tag IDs. |
| `applyType` | String | Apply type label. |
| `applyMethod` | String | Apply method label. |
| `contractType` | String | The source's own contract label. |
| `isRemote` | Boolean | Remote flag from the listing. |
| `isSponsored` | Boolean | Sponsored listing flag. |
| `hasCompensation` | Boolean | Whether a pay range was published. |
| `compensationMin` | Number | Bottom of the range, or `0` when none was published. |
| `compensationMax` | Number | Top of the range, or `0` when none was published. |
| `compensationUnit` | String | Pay unit, `Annually` or `Hourly` when set. |
| `descriptionText` | String | The full posting as plain text. |
| `imageUrls` | Array | Direct logo and banner image URLs. |
| `source` | String | Always `healthecareers`. |

## What inputs does it accept?

| Parameter | Type | Default | What it does |
|---|---|---|---|
| `startUrl` | String | empty | A Healthecareers search URL. When set, it drives the run and keyword and location are ignored. |
| `keyword` | String | `nurse` | Search term such as nurse, physician, or therapist. Ignored when `startUrl` is set. |
| `location` | String | empty | City, state, or region filter. Ignored when `startUrl` is set. |
| `results_wanted` | Integer | `20` | Maximum jobs to save. Must be 1 or more. |
| `max_pages` | Integer | `20` | Maximum search result pages to read. Must be 1 or more. |
| `collect_details` | Boolean | `true` | Fetch each job detail for the full description, employment types, and apply metadata. Turn it off for a faster listing-only run. |
| `proxyConfiguration` | Object | `{"useApifyProxy": true}` | Proxy settings. Apify Proxy is on by default so large runs can describe every job. |

A run ends when it reaches `results_wanted`, `max_pages`, or the last page of results, whichever happens first.

The input schema has no pay-range, remote-only, or date-posted filter, and no separate sort or radius field. Sort order and radius are honored when a `startUrl` carries them.

## Example runs

Search a specialty in one state:

```json
{
  "keyword": "physical therapist",
  "location": "Texas",
  "results_wanted": 50
}
```

Reproduce a search you built on the site:

```json
{
  "startUrl": "https://www.healthecareers.com/search-jobs/pharmacist",
  "results_wanted": 100
}
```

Collect a larger set with full descriptions:

```json
{
  "keyword": "nurse",
  "results_wanted": 200,
  "max_pages": 3,
  "collect_details": true
}
```

`useApifyProxy` is already the default, so that block does not need to name a proxy.

## Sample output

One real record from a 200-job nurse run, with `descriptionText` shortened here. The dataset holds the full text.

```json
{
  "id": "184d25aa-93c1-4d11-af52-270359f73d74",
  "jobCode": "13655117",
  "title": "Nurse Practitioner",
  "headline": "We are looking for a Nurse Practitioner to support our growing practice. The ideal candidate will have a cardio/vascular background and procedure experience (preferred but not required).",
  "url": "https://www.healthecareers.com/job/nurse-practitioner/13655117",
  "postedDate": "2026-11-26T09:50:30.857",
  "postedDatePhrase": "1 week ago",
  "companyId": "7f5b1a9d-4532-e111-9386-0050569c0075",
  "companyName": "Cardiovascular Institute of San Diego",
  "companyProfileUrl": "https://www.healthecareers.com/healthcare-employers/cardiovascular-institute-of-san-diego/66630",
  "locationText": "Chico, California",
  "city": "Chico",
  "state": "CA",
  "countryCode": "USA",
  "latitude": 39.7578,
  "longitude": -121.8161,
  "profession": "Nurse Practitioner (NP)",
  "category": "Cardiology",
  "employmentTypes": ["Full-Time"],
  "disciplines": ["Nurse Practitioner (NP)", "Cardiology"],
  "specialties": ["Cardiology"],
  "tags": ["Relocation Assistance", "401(K)", "Paid Time Off", "Health Insurance", "Full-Time", "Dental Insurance", "Vision Insurance"],
  "applyType": "Resume",
  "applyMethod": "Resume",
  "contractType": "VALUE_BASED",
  "isRemote": false,
  "isSponsored": false,
  "hasCompensation": true,
  "compensationMin": 125000,
  "compensationMax": 150000,
  "compensationUnit": "Annually",
  "descriptionText": "Schedule: Monday- Thursday (4/days 8 hours, work week) Pay range $125,000-150,000 per year Company: Heart and Vascular Centers of America Job description: We are looking for a Nurse Practitioner to support our growing practice...",
  "imageUrls": ["https://media.healthecareers.com/wp-content/uploads/2022/02/11225847/logo-4.png"],
  "source": "healthecareers"
}
```

## What affects the results?

Descriptions need one request per job. The search response carries no description field, so the Actor fetches each detail page separately, and Healthecareers limits how many detail requests one address can make before it answers with a captcha.

- With Apify Proxy, the default, the Actor works from rotating addresses and can describe every job in the run. A 200-job nurse run saved 200 records with 200 descriptions and no skips.
- Without a proxy, descriptions stop after about 40 jobs. Those records still carry every listing field, and the run finishes normally.

Optional fields appear only when the employer published the data. In the same 200-job run, 164 records had employment types and image URLs, 164 had an employer profile link, 45 had a pay range, and every record had a description and tags.

Compensation is reported as posted. Jobs without a published range still carry `compensationMin` and `compensationMax`, both `0`, and no `compensationUnit`; check `hasCompensation` before reading the numbers.

`contractType` is the source's own label. That run contained `VALUE_BASED`, `NURSING_ALLIED`, `PPA`, `PROMO`, and `SLOTPlus`, so treat it as a Healthecareers category rather than a normalized contract type. Use `employmentTypes` for values such as `Full-Time`.

Duplicates inside one run are removed by `id`, `jobCode`, or `url`. The same vacancy can still appear in two separate runs, so deduplicate on `jobCode` when you merge datasets.

A block with nothing saved fails the run with an error instead of writing an empty dataset. A search that matches no jobs finishes with an empty dataset.

## How do you export or connect the data?

Every run writes to an Apify dataset. Download it as JSON, CSV, or Excel from the Output tab, or read it through the [Apify API](https://docs.apify.com/api/v2). The Overview tab shows job title, company, location, posted age, profession, and URL.

Connect the dataset to Google Sheets, Airtable, Make, Zapier, or a webhook from Apify Console when you want the data to move on its own.

## Frequently asked questions

### Does the start URL override keyword and location?

Yes. A supplied `startUrl` runs on its own. The Actor reads the keyword, location, category, page, sort, and radius from the URL and ignores separate keyword or location values.

### How do I collect more than 20 jobs?

Raise `results_wanted`. Also raise `max_pages` when your target is larger than 20 pages of 100 results, because the run stops at whichever cap it reaches first.

### Why are some descriptions missing?

The site throttles detail requests per address. Without a proxy, the Actor describes about 40 jobs and saves the rest with listing fields only. Enable Apify Proxy, the default, to describe every job.

### Does the Actor remove duplicate jobs?

Within a run, yes, by job id, job code, and URL. Across runs it does not, so match on `jobCode` when you combine datasets.

### Why is compensation empty on some records?

The employer posted no pay range. `hasCompensation` is `false` and both range fields are `0`. In a 200-job nurse run, 45 jobs had a range.

### Can I filter for remote jobs or a pay range?

The input schema has no such filter. Collect the search you want, then filter on `isRemote`, `hasCompensation`, `compensationMin`, and `compensationMax` after the run.

### Are empty fields included?

No. A field with no value is left out of the record, so each record carries only the data the source supplied.

## Related Actors

More job-board scrapers from the same Apify account:

- [Nurse.com Jobs Scraper](https://apify.com/just_martin/nurse-com-jobs-scraper) collects nursing job listings from Nurse.com, with pay, shift, and qualification fields.
- [SimplyHired Jobs Scraper](https://apify.com/just_martin/simplyhired-scraper) collects public job listings from SimplyHired by keyword, location, or a prepared search URL.
- [ZipRecruiter Jobs Scraper](https://apify.com/just_martin/ziprecruiter-jobs-scraper) collects job listings from ZipRecruiter, including compensation, work style, and apply links.
- [Fast LinkedIn Job Scraper](https://apify.com/just_martin/fast-linkedin-job-scraper) collects public job listings from LinkedIn for hiring research and job market analysis.

## Support

For issues or feature requests, use the contact options on the Actor page in Apify Console.

## Legal notice

Use this Actor in line with the [Healthecareers terms of service](https://www.healthecareers.com/) and applicable law. You are responsible for how you collect and use the data.
