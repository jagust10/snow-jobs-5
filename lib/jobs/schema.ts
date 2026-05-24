export type JobSource =
  | "LinkedIn"
  | "Indeed"
  | "Glassdoor"
  | "Dice"
  | "Built In"
  | "USAJOBS"
  | "Remotive"
  | "RemoteOK"
  | "RemoteJobs.org"
  | "Arbeitnow"
  | "The Muse"
  | "Himalayas";

export type WorkMode = "remote" | "hybrid" | "onsite" | "unknown";

export type NormalizedJob = {
  id: string;
  title: string;
  company: string;
  location: string;
  source: JobSource;
  sourceUrl: string;
  postedAt: string;
  salary?: string;
  workMode: WorkMode;
  employmentType: "full-time" | "contract" | "part-time" | "unknown";
  summary: string;
  skills: string[];
};

export type JobSearchQuery = {
  query: string;
  location: string;
  sources: JobSource[];
};

export type JobsApiResponse = {
  jobs: NormalizedJob[];
  meta: {
    query: string;
    location: string;
    sources: JobSource[];
    total: number;
    generatedAt: string;
    failedSources?: JobSource[];
    providerErrors?: Partial<Record<JobSource, string>>;
    providerNotes?: Partial<Record<JobSource, string>>;
    cacheAgeSeconds?: number;
  };
};

export const JOB_SOURCES: JobSource[] = [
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
];

export function isJobSource(value: string): value is JobSource {
  return JOB_SOURCES.includes(value as JobSource);
}
