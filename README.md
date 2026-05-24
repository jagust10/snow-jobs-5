# ServiceNow Job Finder

Next.js App Router app for searching normalized ServiceNow jobs across multiple live job sources.

## Run Locally

```powershell
npm install
npm run dev
```

Open `http://localhost:3000`.

If `npm` is not available on this machine, use the dependency-free fallback server:

```powershell
node local-server.cjs
```

## Deploy To A Website

The easiest deployment path is Vercel:

1. Push this folder to a GitHub repository.
2. Go to `https://vercel.com/new`.
3. Import the repository.
4. Keep the default Next.js settings.
5. Add environment variables if you want USAJOBS live results:
   - `USAJOBS_API_KEY`
   - `USAJOBS_USER_AGENT`
6. Add `RAPIDAPI_KEY` if you want LinkedIn, Indeed, and Glassdoor results through the JSearch API.
7. Click Deploy.

Vercel will give you a public URL like:

```text
https://your-project-name.vercel.app
```

## Provider Notes

The app only displays jobs with a valid HTTP posting URL and filters for listings whose title,
company, location, or description contains the keyword `servicenow`.

Current sources:

- Dice
- Built In
- LinkedIn via JSearch API
- Indeed via JSearch API
- Glassdoor via JSearch API
- USAJOBS
- Remotive
- RemoteOK
- RemoteJobs.org
- Arbeitnow
- The Muse
- Himalayas

LinkedIn, Indeed, and Glassdoor do not provide simple open public job-search APIs for this use case, so this app uses JSearch through RapidAPI when `RAPIDAPI_KEY` is configured.
Dice and Built In are best-effort live page readers and may return provider notes if their markup blocks parsing.
USAJOBS uses the official API and requires credentials. RemoteJobs.org requests visible attribution when displaying its listings.
