# Deploying Ignis to a public Hugging Face Space (code stays private)

The Space is public, so anyone can open the app. It only holds `Dockerfile` and
`README.md` from this folder. At build time it clones the private GitHub repo
`annet-antony/astroBoo` with a read-only token you store as a Space secret.
Visitors see the app and those two files, never your source code or data files.

## 1. Code and data on GitHub
The Space builds whatever is on the deployed branch (default `main`) of the
private repo, including the fire CSVs in `data/raw/`. Push your changes and
merge them into `main`, or set the `BRANCH` variable in step 4.

## 2. GitHub token (read-only)
1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → *Generate new token*.
2. Repository access: **Only select repositories** → `annet-antony/astroBoo`.
   (If the repo belongs to someone else, they create the token, or add you with access.)
3. Permissions → Repository permissions → **Contents: Read-only**. Nothing else.
4. Expiry: a date after the hackathon. Copy the token.

## 3. Create the Space
1. https://huggingface.co/new-space
2. Name: e.g. `ignis` · SDK: **Docker** → *Blank* · Hardware: **CPU basic (free)** · Visibility: **Public**.

## 4. Add the secret (and optional variables)
Space → **Settings** → *Variables and secrets*:
- **New secret**: name `GITHUB_TOKEN`, value: the token from step 2.
- Optional **New variable** `BRANCH` (e.g. `feature/responder-deploy`) if you are not deploying `main`.
- Optional **New variable** `REPO` if the repository moves.

## 5. Upload the two Space files
Space → **Files** → *Add file* → *Upload files*: upload `Dockerfile` and `README.md`
from this folder (replace the README the Space created). Commit.

The build starts on its own (about 5–10 minutes the first time; watch the *Logs* tab).
Your link: `https://<your-hf-username>-ignis.hf.space`.

First visit after a build or a sleep: allow about 30–60 seconds. The backend loads the
fire data, downloads the WorldPop population raster once, and trains each area's
risk model on first use.

## 6. Updating code or data (e.g. the real NASA data on the 14th)
1. Put the new MODIS and VIIRS CSVs in `data/raw/`. Any FIRMS file names work
   (the loader tells MODIS from VIIRS by the columns and values). Remove the old
   sample files if they should no longer be used. Download Italy only.
2. Check locally: start the backend and look for the log line
   `Fire files: {...: 'MODIS', ...: 'VIIRS'}` and `Loaded N detections`.
3. Commit, push and merge to the deployed branch.
4. Space → Settings → **Factory rebuild** (a normal restart reuses the cached clone).

## Good to know
- Free Spaces sleep after ~48 h without visitors; open the link before judging.
- The disk resets on every rebuild: users sign in again and caches rebuild by themselves.
- If the build fails at the clone step: check the secret name is exactly `GITHUB_TOKEN`,
  the token has *Contents: Read-only* on the repo, and it has not expired.
