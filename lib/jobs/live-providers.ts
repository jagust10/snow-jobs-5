import type { JobSearchQuery, JobSource, NormalizedJob, WorkMode } from "./schema";

type ProviderResult = {
  jobs: NormalizedJob[];
  error?: string;
  hadProviderFailure?: boolean;
};

type JobProvider = (search: JobSearchQuery) => Promise<ProviderResult>;

type JsonRecord = Record<string, unknown>;

const CACHE_TTL_MS = 1000 * 60 * 15;
const DEFAULT_KEYWORD = "servicenow";
const STARTUP_SEARCH: JobSearchQuery = {
  query: DEFAULT_KEYWORD,
  location: "Remote",
  sources: [
    "LinkedIn",
    "Indeed",
    "Glassdoor",
    "Dice",
    "Built In",
    "USAJOBS",
    "Remotive",
    "RemoteOK",
    "RemoteJobs.org",
    "Arbeitnow",
    "The Muse",
    "Himalayas"
  ]
};

let cachedScan:
  | {
      searchKey: string;
      jobs: NormalizedJob[];
      providerErrors: Partial<Record<JobSource, string>>;
      providerNotes: Partial<Record<JobSource, string>>;
      scannedAt: number;
    }
  | null = null;

let startupScanPromise: Promise<void> | null = null;

function searchKey(search: JobSearchQuery) {
  return JSON.stringify({
    query: normalizeKeyword(search.query),
    location: search.location.toLowerCase(),
    sources: [...search.sources].sort()
  });
}

function normalizeKeyword(value: string) {
  return value.trim().toLowerCase() || DEFAULT_KEYWORD;
}

function hasKeyword(job: Pick<NormalizedJob, "title" | "company" | "location" | "summary">, keyword: string) {
  const text = [job.title, job.company, job.location, job.summary]
    .join(" ")
    .toLowerCase();

  return text.includes(normalizeKeyword(keyword));
}

function matchesLocation(job: NormalizedJob, location: string) {
  const normalizedLocation = location.trim().toLowerCase();

  if (!normalizedLocation || normalizedLocation === "remote" || normalizedLocation === "anywhere") {
    return true;
  }

  return (
    job.location.toLowerCase().includes(normalizedLocation) ||
    (job.workMode === "remote" && normalizedLocation.includes("remote"))
  );
}

function filterValidJobs(jobs: NormalizedJob[], search: JobSearchQuery) {
  const seen = new Set<string>();

  return jobs
    .filter((job) => isValidHttpUrl(job.sourceUrl))
    .filter((job) => hasKeyword(job, search.query))
    .filter((job) => matchesLocation(job, search.location))
    .filter((job) => {
      const key = `${job.sourceUrl}|${job.title}|${job.company}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function isValidHttpUrl(value?: string) {
  if (!value) return false;

  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function toSourceId(source: JobSource, value: string) {
  return `${source.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")}`;
}

function stripHtml(value = "") {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function text(value: unknown, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function inferWorkMode(value: string): WorkMode {
  const lower = value.toLowerCase();

  if (lower.includes("remote")) return "remote";
  if (lower.includes("hybrid")) return "hybrid";
  if (lower.includes("on-site") || lower.includes("onsite") || lower.includes("in-office")) {
    return "onsite";
  }

  return "unknown";
}

function inferEmploymentType(value: string): NormalizedJob["employmentType"] {
  const lower = value.toLowerCase();

  if (lower.includes("contract") || lower.includes("freelance")) return "contract";
  if (lower.includes("part")) return "part-time";
  if (lower.includes("full")) return "full-time";
  return "unknown";
}

function skillsFrom(...values: string[]) {
  const textValue = values.join(" ").toLowerCase();
  const skills = textValue.includes(DEFAULT_KEYWORD) ? ["ServiceNow"] : [];

  for (const skill of ["ITSM", "ITOM", "CMDB", "HRSD", "CSM", "JavaScript", "IntegrationHub"]) {
    if (textValue.includes(skill.toLowerCase())) {
      skills.push(skill);
    }
  }

  return skills.filter((skill, index) => skills.indexOf(skill) === index);
}

async function fetchJson(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: {
      accept: "application/json",
      "user-agent":
        "Mozilla/5.0 (compatible; ServiceNowJobFinder/0.2; +https://vercel.app)",
      ...init?.headers
    },
    next: { revalidate: 900 }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.json();
}

async function fetchText(url: string) {
  const response = await fetch(url, {
    headers: {
      accept: "text/html,application/xhtml+xml",
      "user-agent":
        "Mozilla/5.0 (compatible; ServiceNowJobFinder/0.2; +https://vercel.app)"
    },
    next: { revalidate: 900 }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.text();
}

function sourceSearchUrl(source: JobSource, query: string, location: string) {
  const q = encodeURIComponent(query);
  const l = encodeURIComponent(location);

  switch (source) {
    case "Dice":
      return `https://www.dice.com/jobs?q=${q}&location=${l}`;
    case "LinkedIn":
      return `https://www.linkedin.com/jobs/search/?keywords=${q}&location=${l}`;
    case "Indeed":
      return `https://www.indeed.com/jobs?q=${q}&l=${l}`;
    case "Glassdoor":
      return `https://www.glassdoor.com/Job/jobs.htm?sc.keyword=${q}&locT=C&locId=${l}`;
    case "Built In":
      return `https://builtin.com/jobs?search=${q}&location=${l}`;
    case "USAJOBS":
      return `https://www.usajobs.gov/Search/Results?k=${q}&l=${l}`;
    case "The Muse":
      return `https://www.themuse.com/search?keyword=${q}`;
    case "Himalayas":
      return `https://himalayas.app/jobs?search=${q}`;
    case "Remotive":
      return `https://remotive.com/remote-jobs/search?search=${q}`;
    case "RemoteOK":
      return `https://remoteok.com/remote-${q}-jobs`;
    case "RemoteJobs.org":
      return `https://remotejobs.org/remote-jobs/${q}`;
    case "Arbeitnow":
      return `https://www.arbeitnow.com/jobs?search=${q}`;
  }
}

function parseJsonLdJobs(html: string, source: JobSource, fallbackUrl: string): NormalizedJob[] {
  const scriptRegex =
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const jobs: NormalizedJob[] = [];
  let match: RegExpExecArray | null;

  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as JsonRecord | JsonRecord[];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const jobItems = items.flatMap((item) => {
        if (item["@type"] === "JobPosting") return [item];
        const graph = item["@graph"];
        if (Array.isArray(graph)) {
          return graph.filter((entry) => (entry as JsonRecord)["@type"] === "JobPosting") as JsonRecord[];
        }
        return [];
      });

      for (const item of jobItems) {
        const hiringOrganization = item.hiringOrganization as JsonRecord | string | undefined;
        const company =
          typeof hiringOrganization === "string"
            ? hiringOrganization
            : text(hiringOrganization?.name, "Unknown company");
        const jobLocation = item.jobLocation as JsonRecord | undefined;
        const address = jobLocation?.address as JsonRecord | undefined;
        const applicantLocation = item.applicantLocationRequirements as JsonRecord | undefined;
        const location =
          text(address?.addressLocality) ||
          text(address?.addressRegion) ||
          text(applicantLocation?.name) ||
          "Remote";
        const title = stripHtml(text(item.title));
        const url = text(item.url, fallbackUrl);
        const description = stripHtml(text(item.description));

        if (!title || !isValidHttpUrl(url)) continue;

        jobs.push({
          id: toSourceId(source, `${title}-${company}-${location}`),
          title,
          company: stripHtml(company),
          location: stripHtml(location),
          source,
          sourceUrl: url,
          postedAt: text(item.datePosted, new Date().toISOString()),
          salary: undefined,
          workMode: inferWorkMode(`${title} ${location} ${description}`),
          employmentType: inferEmploymentType(String(item.employmentType || "")),
          summary: description.slice(0, 260) || `${title} at ${company}`,
          skills: skillsFrom(title, description)
        });
      }
    } catch {
      continue;
    }
  }

  return jobs;
}

async function fetchJsonLdProvider(source: "Dice" | "Built In", search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const url = sourceSearchUrl(source, search.query, search.location);
    const html = await fetchText(url);
    const jobs = filterValidJobs(parseJsonLdJobs(html, source, url), search).slice(0, 15);

    return {
      jobs,
      error: jobs.length === 0 ? `${source} returned no valid ServiceNow postings.` : undefined
    };
  } catch (error) {
    return {
      jobs: [],
      error: `${source} live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

function sourcePublisherMatches(source: "LinkedIn" | "Indeed" | "Glassdoor", publisher: string, url: string) {
  const textValue = `${publisher} ${url}`.toLowerCase();

  if (source === "LinkedIn") return textValue.includes("linkedin");
  if (source === "Indeed") return textValue.includes("indeed");
  return textValue.includes("glassdoor");
}

async function fetchJSearchProvider(
  source: "LinkedIn" | "Glassdoor",
  search: JobSearchQuery
): Promise<ProviderResult> {
  const apiKey = process.env.RAPIDAPI_KEY;

  if (!apiKey) {
    return {
      jobs: [],
      error: `${source} requires RAPIDAPI_KEY for JSearch API results.`,
      hadProviderFailure: true
    };
  }

  try {
    const query = `${search.query} jobs ${search.location}`.trim();
    const payload = (await fetchJson(
      `https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(
        query
      )}&page=1&num_pages=2&date_posted=month`,
      {
        headers: {
          "x-rapidapi-key": apiKey,
          "x-rapidapi-host": "jsearch.p.rapidapi.com"
        }
      }
    )) as { data?: JsonRecord[] };

    const jobs = filterValidJobs(
      (payload.data ?? [])
        .filter((item) =>
          sourcePublisherMatches(
            source,
            text(item.job_publisher),
            text(item.job_apply_link, text(item.job_google_link))
          )
        )
        .map((item) => {
          const title = text(item.job_title, "Untitled role");
          const company = text(item.employer_name, "Unknown company");
          const description = stripHtml(text(item.job_description));
          const location = [
            text(item.job_city),
            text(item.job_state),
            text(item.job_country)
          ]
            .filter(Boolean)
            .join(", ");
          const applyUrl = text(item.job_apply_link, text(item.job_google_link));

          return {
            id: toSourceId(source, text(item.job_id, `${title}-${company}-${applyUrl}`)),
            title,
            company,
            location: location || search.location || "Remote",
            source,
            sourceUrl: applyUrl,
            postedAt: text(item.job_posted_at_datetime_utc, new Date().toISOString()),
            salary: undefined,
            workMode: inferWorkMode(`${title} ${location} ${description} ${item.job_is_remote ? "remote" : ""}`),
            employmentType: inferEmploymentType(text(item.job_employment_type)),
            summary: description.slice(0, 260),
            skills: skillsFrom(title, description)
          } satisfies NormalizedJob;
        }),
      search
    );

    return {
      jobs,
      error: jobs.length === 0 ? `${source} API returned no valid ServiceNow postings.` : undefined
    };
  } catch (error) {
    return {
      jobs: [],
      error: `${source} API fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

function apifyIndeedInput(search: JobSearchQuery) {
  const override = process.env.APIFY_INDEED_INPUT_JSON;

  if (override) {
    try {
      return JSON.parse(override);
    } catch {
      return {
        query: search.query,
        location: search.location,
        maxItems: 25
      };
    }
  }

  return {
    query: search.query,
    location: search.location,
    maxItems: 25,
    proxyConfiguration: {
      useApifyProxy: true
    }
  };
}

function apifyIndeedUrl(actorId: string) {
  return `https://api.apify.com/v2/acts/${encodeURIComponent(
    actorId
  )}/run-sync-get-dataset-items?clean=true&format=json`;
}

function firstText(item: JsonRecord, keys: string[]) {
  for (const key of keys) {
    const value = text(item[key]);
    if (value) return value;
  }

  return "";
}

function nestedCompany(item: JsonRecord) {
  const company = item.company as JsonRecord | string | undefined;

  if (typeof company === "string") return company;

  return text(company?.name);
}

async function fetchApifyIndeed(search: JobSearchQuery): Promise<ProviderResult> {
  const token = process.env.APIFY_TOKEN;
  const actorId = process.env.APIFY_INDEED_ACTOR_ID || "hMvNSpz3JnHgl5jkh";

  if (!token) {
    return {
      jobs: [],
      error: "Indeed requires APIFY_TOKEN for the configured Apify actor.",
      hadProviderFailure: true
    };
  }

  try {
    const response = await fetch(apifyIndeedUrl(actorId), {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify(apifyIndeedInput(search))
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = (await response.json()) as JsonRecord[];
    const jobs = filterValidJobs(
      payload.map((item) => {
        const title = firstText(item, ["title", "jobTitle", "job_title", "position", "name"]);
        const company =
          firstText(item, ["companyName", "company_name", "employerName", "employer_name"]) ||
          nestedCompany(item) ||
          "Unknown company";
        const description = stripHtml(
          firstText(item, ["description", "jobDescription", "job_description", "summary"])
        );
        const location = firstText(item, ["location", "jobLocation", "formattedLocation", "city"]);
        const sourceUrl = firstText(item, [
          "url",
          "jobUrl",
          "job_url",
          "jobApplyUrl",
          "applyUrl",
          "apply_url",
          "link"
        ]);

        return {
          id: toSourceId("Indeed", firstText(item, ["id", "jobId", "job_id"]) || `${title}-${company}-${sourceUrl}`),
          title: title || "Indeed role",
          company,
          location: location || search.location || "Remote",
          source: "Indeed",
          sourceUrl,
          postedAt: firstText(item, [
            "postedAt",
            "posted_at",
            "date",
            "publicationDate",
            "createdAt"
          ]) || new Date().toISOString(),
          salary: firstText(item, ["salary", "salaryText", "salary_text"]) || undefined,
          workMode: inferWorkMode(`${title} ${location} ${description}`),
          employmentType: inferEmploymentType(firstText(item, ["jobType", "job_type", "employmentType"])),
          summary: description.slice(0, 260) || `${title} at ${company}`,
          skills: skillsFrom(title, description)
        } satisfies NormalizedJob;
      }),
      search
    );

    return {
      jobs,
      error: jobs.length === 0 ? "Indeed Apify actor returned no valid ServiceNow postings." : undefined
    };
  } catch (error) {
    return {
      jobs: [],
      error: `Indeed Apify actor failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchRemotive(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson(
      `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(search.query)}`
    )) as { jobs?: JsonRecord[] };
    const jobs = filterValidJobs(
      (payload.jobs ?? []).map((item) => {
        const title = text(item.title, "Untitled role");
        const company = text(item.company_name, "Unknown company");
        const description = stripHtml(text(item.description));

        return {
          id: toSourceId("Remotive", `${item.id || title}-${company}`),
          title,
          company,
          location: text(item.candidate_required_location, "Remote"),
          source: "Remotive",
          sourceUrl: text(item.url),
          postedAt: text(item.publication_date, new Date().toISOString()),
          salary: text(item.salary) || undefined,
          workMode: "remote",
          employmentType: inferEmploymentType(text(item.job_type)),
          summary: description.slice(0, 260),
          skills: skillsFrom(title, description, text(item.tags))
        } satisfies NormalizedJob;
      }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "Remotive returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `Remotive live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchRemoteOk(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson("https://remoteok.com/api")) as JsonRecord[];
    const jobs = filterValidJobs(
      payload
        .filter((item) => item && item.position)
        .map((item) => {
          const title = text(item.position, "Untitled role");
          const company = text(item.company, "Unknown company");
          const description = stripHtml(text(item.description));
          const url = text(item.url) || `https://remoteok.com/remote-jobs/${item.id}`;

          return {
            id: toSourceId("RemoteOK", String(item.id || `${title}-${company}`)),
            title,
            company,
            location: text(item.location, "Remote"),
            source: "RemoteOK",
            sourceUrl: url,
            postedAt: text(item.date, new Date().toISOString()),
            salary: undefined,
            workMode: "remote",
            employmentType: "unknown",
            summary: description.slice(0, 260) || `${title} at ${company}`,
            skills: skillsFrom(title, description, Array.isArray(item.tags) ? item.tags.join(" ") : "")
          } satisfies NormalizedJob;
        }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "RemoteOK returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `RemoteOK live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchRemoteJobsOrg(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson(
      `https://remotejobs.org/api/v1/jobs?q=${encodeURIComponent(search.query)}&limit=50`
    )) as { jobs?: JsonRecord[] } | JsonRecord[];
    const items = Array.isArray(payload) ? payload : (payload as { data?: JsonRecord[] }).data ?? payload.jobs ?? [];
    const jobs = filterValidJobs(
      items.map((item) => {
        const title = text(item.title, "Untitled role");
        const company = text(item.company, text((item.company as JsonRecord | undefined)?.name, "Unknown company"));
        const description = stripHtml(text(item.description));
        const url = text(item.url) || text(item.apply_url) || text(item.application_url);

        return {
          id: toSourceId("RemoteJobs.org", String(item.id || `${title}-${company}`)),
          title,
          company,
          location: text(item.location, "Remote"),
          source: "RemoteJobs.org",
          sourceUrl: url,
          postedAt: text(item.created_at, text(item.published_at, new Date().toISOString())),
          salary: text(item.salary) || undefined,
          workMode: "remote",
          employmentType: inferEmploymentType(text(item.type)),
          summary: description.slice(0, 260),
          skills: skillsFrom(title, description)
        } satisfies NormalizedJob;
      }),
      search
    );

    return {
      jobs,
      error: jobs.length === 0 ? "RemoteJobs.org returned no valid ServiceNow postings." : undefined
    };
  } catch (error) {
    return {
      jobs: [],
      error: `RemoteJobs.org live fetch failed: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
      hadProviderFailure: true
    };
  }
}

async function fetchArbeitnow(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson("https://www.arbeitnow.com/api/job-board-api")) as {
      data?: JsonRecord[];
    };
    const jobs = filterValidJobs(
      (payload.data ?? []).map((item) => {
        const title = text(item.title, "Untitled role");
        const company = text(item.company_name, "Unknown company");
        const description = stripHtml(text(item.description));
        const tags = Array.isArray(item.tags) ? item.tags.join(" ") : "";

        return {
          id: toSourceId("Arbeitnow", String(item.slug || `${title}-${company}`)),
          title,
          company,
          location: text(item.location, "Remote"),
          source: "Arbeitnow",
          sourceUrl: text(item.url),
          postedAt: item.created_at
            ? new Date(Number(item.created_at) * 1000).toISOString()
            : new Date().toISOString(),
          salary: undefined,
          workMode: inferWorkMode(`${title} ${item.location || ""} ${item.remote ? "remote" : ""}`),
          employmentType: "unknown",
          summary: description.slice(0, 260),
          skills: skillsFrom(title, description, tags)
        } satisfies NormalizedJob;
      }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "Arbeitnow returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `Arbeitnow live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchTheMuse(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson(
      `https://www.themuse.com/api/public/jobs?category=Software%20Engineering&page=1`
    )) as { results?: JsonRecord[] };
    const jobs = filterValidJobs(
      (payload.results ?? []).map((item) => {
        const companyRecord = item.company as JsonRecord | undefined;
        const refs = item.refs as JsonRecord | undefined;
        const levels = Array.isArray(item.levels)
          ? item.levels.map((level) => text((level as JsonRecord).name)).join(" ")
          : "";
        const locations = Array.isArray(item.locations)
          ? item.locations.map((location) => text((location as JsonRecord).name)).filter(Boolean)
          : [];
        const title = text(item.name, "Untitled role");
        const company = text(companyRecord?.name, "Unknown company");
        const contents = stripHtml(text(item.contents));

        return {
          id: toSourceId("The Muse", String(item.id || `${title}-${company}`)),
          title,
          company,
          location: locations.join(", ") || "Remote",
          source: "The Muse",
          sourceUrl: text(refs?.landing_page),
          postedAt: text(item.publication_date, new Date().toISOString()),
          salary: undefined,
          workMode: inferWorkMode(`${title} ${locations.join(" ")} ${contents}`),
          employmentType: inferEmploymentType(levels),
          summary: contents.slice(0, 260),
          skills: skillsFrom(title, contents)
        } satisfies NormalizedJob;
      }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "The Muse returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `The Muse live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchHimalayas(search: JobSearchQuery): Promise<ProviderResult> {
  try {
    const payload = (await fetchJson(
      `https://himalayas.app/jobs/api/search?query=${encodeURIComponent(search.query)}&limit=20`
    )) as { jobs?: JsonRecord[] } | { data?: JsonRecord[] } | JsonRecord[];
    const items = Array.isArray(payload)
      ? payload
      : (payload as { jobs?: JsonRecord[] }).jobs ?? (payload as { data?: JsonRecord[] }).data ?? [];
    const jobs = filterValidJobs(
      items.map((item) => {
        const title = text(item.title, "Untitled role");
        const companyRecord = item.company as JsonRecord | undefined;
        const company = text(companyRecord?.name, text(item.companyName, "Unknown company"));
        const description = stripHtml(text(item.description));
        const url = text(item.url) || text(item.applyUrl) || text(item.applicationUrl);

        return {
          id: toSourceId("Himalayas", String(item.id || `${title}-${company}`)),
          title,
          company,
          location: text(item.location, "Remote"),
          source: "Himalayas",
          sourceUrl: url,
          postedAt: text(item.postedAt, text(item.publishedAt, new Date().toISOString())),
          salary: text(item.salary) || undefined,
          workMode: inferWorkMode(`${title} ${item.location || ""} remote`),
          employmentType: inferEmploymentType(text(item.type)),
          summary: description.slice(0, 260),
          skills: skillsFrom(title, description)
        } satisfies NormalizedJob;
      }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "Himalayas returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `Himalayas live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

async function fetchUsaJobs(search: JobSearchQuery): Promise<ProviderResult> {
  const apiKey = process.env.USAJOBS_API_KEY;
  const userAgent = process.env.USAJOBS_USER_AGENT;

  if (!apiKey || !userAgent) {
    return {
      jobs: [],
      error:
        "USAJOBS requires USAJOBS_API_KEY and USAJOBS_USER_AGENT env vars before live results can load.",
      hadProviderFailure: true
    };
  }

  try {
    const params = new URLSearchParams({
      Keyword: search.query,
      LocationName: search.location,
      ResultsPerPage: "25"
    });

    const payload = (await fetchJson(`https://data.usajobs.gov/api/Search?${params.toString()}`, {
      headers: {
        host: "data.usajobs.gov",
        "user-agent": userAgent,
        "authorization-key": apiKey
      }
    })) as { SearchResult?: { SearchResultItems?: JsonRecord[] } };

    const jobs = filterValidJobs(
      (payload.SearchResult?.SearchResultItems ?? []).map((item) => {
        const descriptor = item.MatchedObjectDescriptor as JsonRecord | undefined;
        const locations = descriptor?.PositionLocation as JsonRecord[] | undefined;
        const remuneration = descriptor?.PositionRemuneration as JsonRecord[] | undefined;
        const userArea = descriptor?.UserArea as JsonRecord | undefined;
        const details = userArea?.Details as JsonRecord | undefined;
        const title = text(descriptor?.PositionTitle, "USAJOBS role");
        const company = text(
          descriptor?.OrganizationName,
          text(descriptor?.DepartmentName, "Federal agency")
        );
        const location = text(locations?.[0]?.LocationName, search.location);
        const summary = stripHtml(text(descriptor?.QualificationSummary, title));

        return {
          id: toSourceId("USAJOBS", text(descriptor?.PositionID, `${title}-${company}`)),
          title,
          company,
          location,
          source: "USAJOBS",
          sourceUrl: text(descriptor?.PositionURI, sourceSearchUrl("USAJOBS", search.query, search.location)),
          postedAt: text(descriptor?.PublicationStartDate, new Date().toISOString()),
          salary: remuneration?.[0]
            ? `${text(remuneration[0].MinimumRange)} - ${text(remuneration[0].MaximumRange)}`
            : undefined,
          workMode: inferWorkMode(`${title} ${location} ${details?.TeleworkEligible || ""}`),
          employmentType: "full-time",
          summary: summary.slice(0, 260),
          skills: skillsFrom(title, summary, "Federal")
        } satisfies NormalizedJob;
      }),
      search
    );

    return { jobs, error: jobs.length === 0 ? "USAJOBS returned no valid ServiceNow postings." : undefined };
  } catch (error) {
    return {
      jobs: [],
      error: `USAJOBS live fetch failed: ${error instanceof Error ? error.message : "unknown error"}`,
      hadProviderFailure: true
    };
  }
}

const providers: Record<JobSource, JobProvider> = {
  LinkedIn: (search) => fetchJSearchProvider("LinkedIn", search),
  Indeed: fetchApifyIndeed,
  Glassdoor: (search) => fetchJSearchProvider("Glassdoor", search),
  Dice: (search) => fetchJsonLdProvider("Dice", search),
  "Built In": (search) => fetchJsonLdProvider("Built In", search),
  USAJOBS: fetchUsaJobs,
  Remotive: fetchRemotive,
  RemoteOK: fetchRemoteOk,
  "RemoteJobs.org": fetchRemoteJobsOrg,
  Arbeitnow: fetchArbeitnow,
  "The Muse": fetchTheMuse,
  Himalayas: fetchHimalayas
};

export async function scanJobs(search: JobSearchQuery) {
  const normalizedSearch = {
    ...search,
    query: normalizeKeyword(search.query)
  };

  const results = await Promise.all(
    normalizedSearch.sources.map(async (source) => {
      const result = await providers[source](normalizedSearch);
      return { source, ...result };
    })
  );

  const providerErrors = results.reduce<Partial<Record<JobSource, string>>>((acc, result) => {
    if (result.error && result.hadProviderFailure) {
      acc[result.source] = result.error;
    }
    return acc;
  }, {});

  const providerNotes = results.reduce<Partial<Record<JobSource, string>>>((acc, result) => {
    if (result.error && !result.hadProviderFailure) {
      acc[result.source] = result.error;
    }
    return acc;
  }, {});

  const jobs = results
    .flatMap((result) => result.jobs)
    .sort((a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime());

  return { jobs, providerErrors, providerNotes };
}

export async function getCachedJobs(search: JobSearchQuery) {
  const normalizedSearch = {
    ...search,
    query: normalizeKeyword(search.query)
  };
  const key = searchKey(normalizedSearch);
  const now = Date.now();

  if (cachedScan && cachedScan.searchKey === key && now - cachedScan.scannedAt < CACHE_TTL_MS) {
    return {
      jobs: cachedScan.jobs,
      providerErrors: cachedScan.providerErrors,
      providerNotes: cachedScan.providerNotes,
      cacheAgeSeconds: Math.round((now - cachedScan.scannedAt) / 1000)
    };
  }

  const result = await scanJobs(normalizedSearch);
  cachedScan = {
    searchKey: key,
    jobs: result.jobs,
    providerErrors: result.providerErrors,
    providerNotes: result.providerNotes,
    scannedAt: now
  };

  return {
    ...result,
    cacheAgeSeconds: 0
  };
}

export function startStartupScan() {
  if (!startupScanPromise) {
    startupScanPromise = getCachedJobs(STARTUP_SEARCH).then(() => undefined);
  }

  return startupScanPromise;
}
