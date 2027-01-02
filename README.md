# astro_cat

astro_cat manages astrophotography FITS files. It takes new files from an incoming folder, reads their headers, checks them, and files them into an organized library with a searchable SQLite catalog. From there you can group files into processing sets with matching calibration frames, track the results, and back everything up to AWS S3.

You can work from the web interface or the command line.

> **No warranty.** astro_cat moves and renames files, and adds an `IMGSESS` keyword to their headers. Back up your data and try it on a small set first.

## Contents

- [Installation](#installation)
- [Configuration](#configuration)
- [Importing files](#importing-files)
- [Web interface](#web-interface)
- [Processing sets](#processing-sets)
- [Command line](#command-line)
- [S3 backup](#s3-backup)
- [File layout](#file-layout)
- [Running as a service](#running-as-a-service)
- [Troubleshooting](#troubleshooting)

## Installation

Requires Python 3.12+ (3.13 recommended).

```bash
git clone https://github.com/smartc/astro_cat.git
cd astro_cat
python3.13 -m venv venv
source venv/bin/activate            # Windows: venv\Scripts\activate
pip install -r requirements.txt
python install_frontend_libs.py     # downloads Vue, Axios, Tailwind and the notes editor
cp config.json.template config.json # then edit the paths
python run_web.py                   # http://localhost:8000
```

On Linux and macOS, `./setup.sh` walks through the same steps interactively.

The database and any missing folders are created on first run.

## Configuration

### Paths

Set these in the `paths` section of `config.json`. `~` and environment variables are expanded.

| Setting | Purpose |
|---------|---------|
| `quarantine_dir` | Incoming folder for new FITS files |
| `image_dir` | The organized library |
| `processing_dir` | Processing sets |
| `notes_dir` | Markdown session notes (can sit inside an Obsidian vault) |
| `database_path` | The SQLite catalog |
| `restore_folder` | Where files restored from S3 are downloaded to; must be set |

### Equipment

Cameras, telescopes and filters are kept in the catalog. Add and change them on the **Equipment** page. Changes apply to the next import.

- **Cameras** are recognized by their width and height in pixels, and by the text in the `INSTRUME` header if that has one of the names you entered.
- **Telescopes** are recognized by their focal length, which has to be the same as `FOCALLEN` in the header. Add a telescope with a reducer as a telescope of its own.

The first start fills the catalog from `cameras.json` and `telescopes.json`. After that the two files are not used.

Filters are kept in the catalog, on the **Filters** page under Equipment. AstroCat knows a filter by the name your capture program writes in the header, so give each filter a name of its own there, such as `L_touptek` and `L_antlia`. Both can be shown as `L`. A new catalog starts with the names in `filters.json`. Files with an unknown name wait in the review queue until you choose the filter.

`profiles/` describes how each capture program writes its headers. N.I.N.A., SGPro, APT, BackyardEOS, MaxIm DL, TheSkyX and Voyager are included.

### Server settings

| Variable | Default | Purpose |
|----------|---------|---------|
| `ASTROCAT_HOST` | `127.0.0.1` | Address the web interface listens on |
| `ASTROCAT_PORT` | `8000` | Web interface port |
| `ASTROCAT_BIND_HOST` | `127.0.0.1` | Address the three services below listen on |
| `ASTROCAT_DB_BROWSER_PORT` | `8081` | Database browser |
| `ASTROCAT_WEBDAV_PORT` | `8082` | WebDAV access to processing sets, and to restored files under `/restored` |
| `ASTROCAT_S3_BACKUP_PORT` | `8083` | S3 backup interface |

### Login

The first time you open the web interface, it asks you to create a username and a password of at least 15 characters. Passwords that are easy to guess are refused. Do this right after installing, because anyone who can reach the page can do it until then. A login lasts 30 days after its last use, and at most 60 days. To change your password or log out, use the user icon at the top of the page. The Account page also shows where you are logged in, and can log out other browsers.

You can also log in with a **passkey** (fingerprint, face, PIN or security key). AstroCat offers to add one when you create your login, and you can add more there. Browsers only allow passkeys over HTTPS or on `localhost`, and each one only works on the address it was added on.

If you forget your password, set a new one on the computer that runs AstroCat:

```bash
python main.py user reset-password
```

It also asks whether to remove your passkeys. Say yes if someone else may have them. To manage passkeys without changing the password:

```bash
python main.py user list-passkeys
python main.py user remove-passkeys --name "My phone"  # just this one
python main.py user remove-passkeys                    # all of them
```

Resetting the password or removing passkeys this way logs you out everywhere, within 30 seconds.

The login protects the web interface on port 8000, including the database browser, WebDAV and S3 pages inside it. It does **not** protect ports 8081 to 8083, so leave `ASTROCAT_BIND_HOST` at `127.0.0.1`. Use HTTPS if you open AstroCat from other computers, so your password isn't sent as plain text. `docs/apache-reverse-proxy.conf` is an example.

## Importing files

Importing has four steps, run from the **Operations** page or the command line:

```bash
python main.py scan raw               # find new files in quarantine
python main.py catalog raw            # read headers and detect imaging sessions
python main.py validate raw           # score each file from 0 to 100
python main.py migrate raw --dry-run  # preview, then run again without --dry-run
```

- **Scores:** files scoring 95 or more can be migrated. The rest wait in the **review queue** on the Operations page, grouped by problem (for example an unknown camera or a missing filter), where you can correct them.
- **Camera matching:** when you identify a camera in the review queue, later files with the same header details are matched automatically.
- **Migration** moves files into the library, renames them, and writes the imaging session ID to the `IMGSESS` header. Duplicates and bad files are set aside in quarantine.

### Automatic import

Turn on monitoring from the Configuration page to check quarantine at a set interval and run the whole import when new files arrive. It also catalogs new processing outputs.

Files changed in the last 30 minutes are left for a later check; you can change that in the settings. If an import fails, the next check tries again.

If another machine copies files into quarantine, create `.upload_token.<machine>` there before the transfer and remove it afterwards. Monitoring waits until it is gone:

```bash
ssh user@server "touch /path/to/quarantine/.upload_token.$(hostname)"
rsync -av /local/data/ user@server:/path/to/quarantine/
ssh user@server "rm -f /path/to/quarantine/.upload_token.$(hostname)"
```

## Web interface

| Page | What it does |
|------|--------------|
| Overview | Sky map, imaging hours and nights by year, new sessions, the sky tonight at your default location, backup health, collection totals and storage use |
| Sky Map | Every target you have imaged on a star chart. Click one for its hours, dates and sessions |
| Targets | Every target with a picture. Search, sort, or show only some of them, such as **Unused** or **New data** (sessions from the last 30 days that you haven't used yet). A bar shows how many of the hours are used in processing |
| Planner | When you can image a target from your site. Search by name, or type RA and Dec. The first chart shows the usable hours in each night of the year, and the second one the altitudes of the target and the moon in the night you choose. You set the lowest altitude, the darkness, the hours you need and how far away the moon must be. The first location is read from the headers of your light frames, and you can name it, add others and choose your default. To take trees and buildings into account, draw a horizon on a chart, paste its points, or read a custom horizon file of N.I.N.A., and export it for N.I.N.A. again; each location can have several, for example one for each pier. A location in North America can also show its Clear Sky Chart: a score for each hour, whether the next nights are GO, MAYBE or NO on the overview, and how much of a target's usable time is clear. It's off until you turn it on. Locations, horizons and the scoring of forecasts are on the Configuration page. Before you choose a target, it suggests some that you haven't imaged: they fill the frame of your camera and telescope, are up at that time of the year and aren't too faint. You can keep to some kinds of target or catalogs. **Frame it** shows the frame of a telescope and camera on the sky survey, and you can turn and move it, or plan a mosaic. Targets can go on wish lists, for example one for each rig. Each can have a description and be for broadband, narrowband or combined targets, and with the Projects page turned on it can belong to a profile in N.I.N.A. **Download for Target Scheduler** makes a CSV file for its bulk import, where you choose the project and the target template with the exposure plans, and the downloaded targets can then be removed from the list. With astrometry.net's index files on the same computer (`index-tycho2-07*.fits`, and the 5200 series for fainter stars), each frame can be downloaded as a synthetic star field to plate solve. `ASTROCAT_STAR_INDEXES` names their folders if they aren't in the usual place |
| Projects | Optional, and off until you turn it on under Target Scheduler on the Configuration page. The projects of Target Scheduler in N.I.N.A. on each of your computers: what was taken, what is left, tonight's plan, and if each project should finish this season at your average pace. It warns about unusual horizons and offsets, shows N.I.N.A.'s horizon over yours, and can import it. AstroCat only reads them, and shows the last answers when a computer is off. It looks every few minutes if they're on, which you can set on the Configuration page. It needs Target Scheduler 5.9 or newer with its API turned on in the profile's preferences, and the Advanced API plugin for N.I.N.A.'s horizon. The camera and telescope come from the name of the profile, such as "CEM70 - ASI2600 - FF130", or you choose them on the Configuration page. Targets named like "M42 Panel 1" and "M42 Panel 2" are one mosaic. Target Scheduler doesn't tell AstroCat which exposure plans are turned off, so click **Not used** beside those to leave them out of the hours. Targets named like `_TEMPLATE - LRGB_` are left out. |
| Files | Search and filter every cataloged file; add files to processing sets |
| Imaging Sessions | Browse capture sessions, edit their notes, and search by target, camera, telescope, filter, frame type, date and session ID. **Used in processing** finds the ones you haven't processed yet |
| Processing Sets | Create and manage processing sets |
| Operations | Import, review queue and cleanup |
| Equipment | Cameras, telescopes and filters, with links to their AstroBin pages. Filters also have their header names |
| Configuration | Edit settings, the limits for frame quality, your locations and horizons, the scoring of forecasts, and the computers with Target Scheduler, and control automatic import |

The menu also opens the database browser.

A processing set shows its newest final image. To pick another, open the set and choose **Change** under the small picture in its summary. Sets without a final image show one of their light frames. The pictures are made when first needed and kept in `thumbnail_cache`, which you can delete at any time.

### Plate solving

This is optional. With an astrometry server, AstroCat finds out exactly where your frames point, and labels the objects in them. Without one, everything else works the same.

On the Configuration page, enter the server's address and turn on **Solve new imaging sessions**. It can be [nova.astrometry.net](https://nova.astrometry.net), which needs an API key from your account there, or a server of your own that works the same way.

- One frame of each target in each imaging session is solved, one at a time in the background. Importing never waits for it.
- The server gets a small copy of the frame, with its approximate position and scale but none of the rest of its header.
- If the server can't be reached, AstroCat tries again every 10 minutes. If a frame can't be solved, it tries up to two others.
- The address and key are kept in `solver.json`, which only your user can read.

To frame a target the same way again, open the imaging session and click the coordinates or the rotation under the picture to copy them. In N.I.N.A. 3, paste the coordinates into the RA or Dec field of the Framing tab. Load the image there, and then paste the angle into the rotation field. Processing sets have the same for their final images. If a final image was solved in PixInsight and saved as XISF, or as a JPG with the same name beside it, that solution is used. Otherwise a small copy is sent to the astrometry server, if solving is turned on. The window also shows how the light frames were framed, with a map if there is more than one framing.

AstroCat keeps the positions in its database and doesn't change your files. To have a final image's position in the XISF file as well, press **Save position in the XISF file** under the picture. The header is changed in a copy, which replaces the file after it was checked. The image data stays the same, but the next S3 backup uploads the file again.

The labels come from the Messier, NGC, IC, Sharpless, Barnard and LDN catalogs and the IAU star names. [catalogs/README.md](catalogs/README.md) has the sources and their terms.

### Star measurements

After an import, AstroCat measures the stars in each new light frame in the background, newest first: how large and how round they are, the signal of stars compared with the noise, and the brightness of the sky. The footer shows how far it is. It waits while files are uploaded, imported or moved, and only reads your files. The figures are kept in the catalog.

**Final Images** on a processing set's page lists each image in the set's `final` folder. It shows the steps from the PixInsight project, which it looks for in the `intermediate` folder, or from the XISF file. **Copy AstroBin description** has them as a short text, and the set's notes get them as a list. **Copy acquisition CSV** copies the details for AstroBin: on the image's page there, choose Edit, Acquisition, Import, and paste them. Check what it includes first, because not every image says which frames it was made from. Filters need their AstroBin ID on the Filters page. `python processing_history.py <image.xisf or project.pxiproject>` shows the steps on the command line.

Open **Quality** under a target on the page of an imaging session or processing set to see them by filter, in a graph of every frame, and in a list of flagged frames. A frame is flagged when its stars are much larger than in the best quarter of your frames of the same target, equipment, filter and exposure, when they are stretched, or when their signal is weak. Flags only point out frames to look at. You can change the limits under **Frame Quality** on the Configuration page.

## Processing sets

A processing set collects the files for one project in its own folder. Files are linked, not copied, so they take almost no extra space.

1. **Choose lights** from Files or Imaging Sessions, and add them to a new or existing set. On the Imaging Sessions page, use **Add to set** on a card, or tick several cards and choose **Add to processing set**. You then choose which targets of each session to add.
2. **Find Calibration** suggests matching darks, flats and bias. The best sets are ticked, and you can choose others. Flats are matched to each imaging session: its own when it has them, otherwise the closest within 90 days with the same camera, telescope, filter and gain. If those were taken at a different camera angle, a set at the same angle is used instead when there is one within 30 days, with the same binning. **Change** lets you pick others, and WBPP folders follow your choice. Darks and bias are the closest with the same gain and offset as the lights, and can be any age. Darks or bias with another gain or offset, and flats with another gain, are never ticked, but you can choose them.
3. **Process** the files in PixInsight or another program. The set's folder is available on disk or over WebDAV.
4. **Save results** in the set's `intermediate` or `final` folder. They are picked up the next time you back up processed files, or run `python main.py scan processed --all-sets`.
5. **Track progress** with the set's status and Markdown notes.

**Find Matching Frames** looks for light frames that aren't in the set but point at the same place with the same camera angle, whatever their target is called. You choose how much they must overlap, how far they may be turned, how many days they may be from the set's nearest night (no limit at first), and whether to include other cameras and telescopes. A frame turned by half a circle counts as the same, as it was taken on the other side of the meridian. It needs the positions that the astrometry server found (see the Configuration page). A set without light frames is compared by its final image. If that has no position yet, **Plate solve this set** finds it. Tick the ones you want and add them, then use Find Calibration.

Tick **Mosaic** and choose its size to find the panels around the set too. A panel counts when it overlaps the set, or another panel that counts, by at least 10%, so the far corners are found as well. Later nights of the same panel are listed together. Add what you tick to the set, or put it in a new one. Stack each panel separately: in one set, WBPP stacks panels with the same filter together, unless a grouping keyword tells them apart.

**Calibration Scoring** rates how well the calibration frames in the set suit its lights.

To take light frames out of a set, tick them under **Framing of the light frames** on its page, by imaging session and target. Calibration that nothing else in the set needs goes with them. Only the links are removed, never your original files.

The table under each target shows the frames for each filter and exposure, with the bias, darks and flats in the set that fit them, and a red number where some light frames have none. Calibration frames that several lines use count in each of them, but their size is only on the first, so the sizes add up to what is in the set. Tick the lines to take out and click **Remove**, which asks first. **Remove frames by quality** under a target takes out the frames past your limits for star size, eccentricity and signal. The limits start as those on the Configuration page, and you can change them, leave some out, or keep all frames of a filter. Find Matching Frames lists the removed frames again, so you can put them back.

To delete a set, use **Delete Set** at the bottom of its page. Its files and notes are kept unless you tick them.

### Matching flats in PixInsight WBPP

Each light is stored next to the flats that calibrate it, in a folder named for the date of the flats:

```
raw/
├── FLATSET_20261219/
│   ├── lights/        # nights of Dec 18 and 19
│   └── flats/         # taken Dec 19
└── calibration/
    ├── darks/
    └── bias/
```

In WBPP, add the set's `raw` folder, then add `FLATSET` as a grouping keyword with **Pre** ticked and **Post** unticked. WBPP reads the value from the folder name, so no headers need to change.

If a set has lights, darks or bias of one camera with different gains, also add `GAIN` as a grouping keyword with **Pre** ticked, and `OFFSET` for different offsets. WBPP reads them from the headers, and can otherwise mix darks or bias of different settings. Tick **Post** as well if you want separate master lights. Find Calibration tells you when a set needs this.

- Files are re-sorted when you add files or remove an object.
- Lights with no matching flats go in `FLATSET_none`.
- Sets created before this feature keep their old folders. To convert one, open it and click **Group by Flats**, which shows a preview first. PixInsight projects that point to the old folders will need their paths updated.
- To copy a set to another machine, use `rsync -L` so the real files are copied instead of the links.

## Command line

Add `--help` to any command for its full options.

| Command | Purpose |
|---------|---------|
| `scan raw\|processed\|all` | Find new files |
| `catalog raw\|processed` | Add files to the catalog |
| `validate raw\|database` | Score files, or show a summary of scores |
| `migrate raw` | Move files into the library |
| `list raw\|processed\|imaging-sessions\|processing-sets` | List files, sessions and processing sets |
| `list cameras\|telescopes\|filters` | List equipment |
| `stats raw\|processed\|storage\|backups` | Show statistics |
| `imaging-session info\|notes` | View a session or edit its notes |
| `processing-set create\|add-files\|info\|update-status\|notes\|open\|archive\|delete` | Manage processing sets |
| `backup processed` | Upload processed files to S3 |
| `verify processed` | Check processed-file backups |
| `config init\|show\|test-db` | Create, view or test the configuration |

Examples:

```bash
python main.py list raw --object M31 --filter Ha --frame-type Light
python main.py list imaging-sessions --recent 10
python main.py processing-set create "M31 LRGB" --file-ids "123,124,125"
python main.py validate raw --check-files --remove-missing --dry-run
```

`processing-set delete` removes the set's whole folder, including your outputs, and its notes, unless you add `--keep-files`.

## S3 backup

Optional. Backs up raw imaging sessions, processed files, notes and the database, and can move them to cheaper Glacier storage over time.

Open the **S3 Backup** page and choose **Set Up**. It helps you create an access key at AWS, creates a bucket (or connects one you have), adds the rules that move backups to cheaper storage, and tests everything. You need an AWS account, and HTTPS to enter the key from another computer.

Then use the buttons on the same page, or the command line:

```bash
python -m s3_backup.cli upload --session-id <id>
python -m s3_backup.cli verify --session-id <id>
python -m s3_backup.cli upload               # everything not yet backed up
python -m s3_backup.cli backup-database
```

The web version runs on port 8083 alongside the main interface.

Processed files are uploaded with `python main.py backup processed --all-sets`.

More detail: [Quick start](s3_backup/QUICK_START.md) · [Full guide](s3_backup/README.md) · [Lifecycle rules](s3_backup/LIFECYCLE_POLICY.md)

## File layout

**Library**

```
<image_dir>/
├── <object>/<camera>/<telescope>/<filter>/<date>/
└── CALIBRATION/<camera>/
    ├── FLAT/<telescope>/<filter>/<date>/
    ├── DARK/<exposure>s/<date>/
    ├── FLAT_DARK/<filter>/<date>/
    └── BIAS/<date>/
```

**Processing set**

```
<processing_dir>/<session_id>/
├── raw/             # links to library files (see above)
├── intermediate/
└── final/
    ├── drafts/
    └── published/
```

**Notes**

```
<notes_dir>/
├── Imaging_Sessions/<year>/<session_id>.md
└── Processing_Sessions/<year>/<session_id>.md
```

## Running as a service

On Linux with systemd:

```bash
sudo ./install_service.sh            # install, enable and start
sudo systemctl restart astro_cat     # after updating
journalctl -u astro_cat -f           # view logs
sudo ./uninstall_service.sh
```

The service waits for the drives in `config.json` to be mounted. If a drive disconnects while the service is running, restart the service once the drive is back.

To use HTTPS, put a reverse proxy in front of port 8000. The other three services are reached through the main app, so only that port needs proxying. See [docs/apache-reverse-proxy.conf](docs/apache-reverse-proxy.conf).

### Updating

```bash
git pull
pip install -r requirements.txt
sudo systemctl restart astro_cat
```

Check [CHANGELOG.md](CHANGELOG.md) for database migrations or other steps.

## Troubleshooting

| Problem | Try |
|---------|-----|
| "Frontend libraries not installed" | `python install_frontend_libs.py` |
| "Configuration file not found" | `cp config.json.template config.json` |
| Port already in use | `ASTROCAT_PORT=8001 python run_web.py` |
| Can't connect from another computer | Set `ASTROCAT_HOST=0.0.0.0` (see [Login](#login) above) |
| Files won't migrate | Check the review queue; they scored below 95 |
| Database problems | `python main.py config test-db` |
| Slow or oversized database | `python scripts/diagnose_performance.py` or `python scripts/diagnose_db_size.py` |

Report bugs at https://github.com/smartc/astro_cat/issues.

## Credits

**Clear Sky Charts** in the planner are by [Dark Dragons Astronomy](https://darkdragonsastro.com) and were created by Attilla Danko. Their data is from the Canadian Meteorological Centre (Environment and Climate Change Canada), with the astronomical forecasts by Allan Rahill, from ECMWF, and from NOAA's HRRR model. They have the [full credits](https://test.cleardarksky.com/about.html). AstroCat isn't affiliated with them. To spare their website, AstroCat asks for a chart at most every 20 minutes, and only while the Overview or the Planner is open. If [SkyDisplay](https://github.com/smartc/SkyDisplay)'s `forecast_verify` collects the chart of your location on the same computer, AstroCat reads it from there and doesn't ask the website at all. It looks for `forecast_verify/forecast_verify.sqlite` next to its own folder, or at `ASTROCAT_FORECAST_DB`.

**Sky survey** pictures and Aladin Lite are by the CDS in Strasbourg.

## License

MIT. See [LICENSE](LICENSE) and [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
