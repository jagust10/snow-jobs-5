import { NextRequest, NextResponse } from "next/server";
import { JOB_SOURCES, isJobSource, type JobSearchQuery, type JobSource } from "@/lib/jobs/schema";
import { getCachedJobs, startStartupScan } from "@/lib/jobs/live-providers";

const DEFAULT_QUERY = "servicenow";
const DEFAULT_LOCATION = "Remote";

export const dynamic = "force-dynamic";

void startStartupScan();

type ParsedSources = { sources: JobSource[] } | { error: string };

function parseSources(value: string | null): ParsedSources {
  if (!value) {
    return { sources: JOB_SOURCES };
  }

  const sources = value
    .split(",")
    .map((source) => source.trim())
    .filter(Boolean);

  const invalidSources = sources.filter((source) => !isJobSource(source));

  if (invalidSources.length > 0) {
    return {
      error: `Unsupported source: ${invalidSources.join(", ")}`
    };
  }

  return { sources: sources as JobSource[] };
}

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const query = params.get("query")?.trim() || DEFAULT_QUERY;
    const location = params.get("location")?.trim() || DEFAULT_LOCATION;
    const parsedSources = parseSources(params.get("sources"));

    if ("error" in parsedSources) {
      return NextResponse.json({ error: parsedSources.error }, { status: 400 });
    }

    const search: JobSearchQuery = {
      query,
      location,
      sources: parsedSources.sources
    };

    const { jobs, providerErrors, providerNotes, cacheAgeSeconds } = await getCachedJobs(search);
    const failedSources = search.sources.filter((source) => providerErrors[source]);

    if (jobs.length === 0 && failedSources.length === search.sources.length) {
      return NextResponse.json(
        {
          error: "All selected job providers failed. Please try again.",
          providerErrors
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      jobs,
      meta: {
        query,
        location,
        sources: search.sources,
        total: jobs.length,
        generatedAt: new Date().toISOString(),
        failedSources,
        providerErrors,
        providerNotes,
        cacheAgeSeconds
      }
    });
  } catch (error) {
    console.error("Failed to fetch mock jobs", error);

    return NextResponse.json(
      { error: "Something went wrong while fetching jobs." },
      { status: 500 }
    );
  }
}
