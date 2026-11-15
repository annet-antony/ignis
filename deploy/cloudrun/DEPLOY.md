# Deploying Ignis to Google Cloud Run

Cloud Run builds the `Dockerfile` at the repository root and runs it on Google's
servers. Everything below runs in **Cloud Shell**, the terminal in your browser at
https://console.cloud.google.com (top right, the `>_` icon), so nothing is installed
on your computer.

## 1. Project and credits (once)
1. Sign in at https://console.cloud.google.com and claim the NASA Space Apps credits
   (or start the free trial). Cloud Run needs a billing account even when credits pay.
2. Create a project, e.g. `ignis` (top bar → project picker → *New project*).
   Note its **Project ID** (e.g. `ignis-123456`).

## 2. Get the code into Cloud Shell
The repository is private, so clone it with the read-only GitHub token
(type the token yourself; don't share it):

```bash
git clone https://annet-antony:YOUR_TOKEN@github.com/annet-antony/ignis.git
cd ignis
```

## 3. Deploy (about 10-15 minutes the first time)
```bash
gcloud config set project YOUR_PROJECT_ID
gcloud run deploy ignis --source . --region europe-west1 --cpu 2 --memory 2Gi --min-instances 1 --max-instances 1 --no-cpu-throttling --timeout 300 --allow-unauthenticated
```
Answer **Y** when it offers to enable APIs or create an Artifact Registry repository.
At the end it prints the **Service URL**, e.g. `https://ignis-xxxxxxxx-ew.a.run.app`.

Why these settings:
- `--min-instances 1`: one copy is always running, so the app never sleeps or cold-starts.
- `--max-instances 1`: sign-in sessions, planned burns and live updates live in one process.
- `--no-cpu-throttling`: CPU stays on between visits, so the 3-hourly NOAA-20 update runs.
- `--cpu 2 --memory 2Gi`: the app peaks at about 0.8 GB; two CPUs keep remote reads parallel.
- `--timeout 300`: the slowest analysis (landslide risk for a new area) can take ~30-60 s.
- `europe-west1` (Belgium): close to Italy and to the European data sources.

## 4. Update after new commits
```bash
cd ~/ignis && git pull && gcloud run deploy ignis --source . --region europe-west1
```
(The other settings are kept from the first deploy.)

## Cost and switching off
Always-on (1 instance, 2 vCPU, 2 GiB, CPU always allocated) is roughly USD 50-110 a month
at list prices, paid from credits. After the hackathon, scale to zero (sleeps when idle,
first visit then takes ~20 s) or delete the service:

```bash
gcloud run services update ignis --region europe-west1 --min-instances 0 --cpu-throttling
gcloud run services delete ignis --region europe-west1
```
