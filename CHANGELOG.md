# Changelog

## v1.15.0

Changes since v1.14.0.

### Added

- Projects page for Target Scheduler in N.I.N.A., which is off until you turn it on on the Configuration page: the projects, targets and exposure plans on each computer, tonight's plan, and how much is left. It shows whether each project should finish this season at your average pace, needs another season or is out of season, and about how many nights it needs. AstroCat only reads, and keeps the last answers for when a computer is off. It looks every 5 minutes if the computers are on, and an open page follows along. You can change how often on the Configuration page. You can look at one computer, and one profile on each, and the page remembers it. The panels of a mosaic open together in the Planner. Add the computers on the Configuration page.
- The targets of a project open and close, each with its hours. Targets named like `_TEMPLATE - LRGB_`, which are only there for the import to copy their exposure plans, are left out of the page and the calculations.
- The seasons of projects use N.I.N.A.'s own horizon and the offset of each project. There's a warning when that horizon is different from the one in AstroCat, when an offset isn't in the normal range of the computer, or when a project doesn't use the horizon. A chart shows both horizons, and N.I.N.A.'s can be imported as a new one.
- In the framing of a target on a wish list, "Back to the saved position" goes back to where you saved it, not to the position in the catalog.
- Choose the camera and telescope of a N.I.N.A. profile under Target Scheduler on the Configuration page, if its name doesn't say them, and the ports of each computer.
- Projects and targets that are turned off or have reached their goal are gray, and there's a warning when a template is turned on.
- A computer on the Configuration page is edited in its own place in the list, under its name.
- Exposure plans can be marked as not used, which leaves them out of the hours and the forecast. Target Scheduler's API doesn't say which ones are turned off.
- Tonight's plan is read again as soon as something changed in Target Scheduler, such as a target that was turned off.
- When Target Scheduler gives an answer that AstroCat doesn't know, only that computer has an error, and it keeps what was read before.
- Move or copy a target to another wish list.
- Each target of a project has its own season and forecast, unless it's a panel of a mosaic, and the project sums them up. Targets named like "M42 Panel 1" and "M42 Panel 2" are a mosaic, also in a project with other targets.
- Wish lists have a description, and can be for broadband, narrowband or combined targets, as Target Scheduler takes the exposure plans of one target template for each import. After the download for Target Scheduler, one click removes the downloaded targets from the list. The type of each row in the file is now the target's name, so Target Scheduler can import one target of a list.

### Changed

- Calibration is matched by gain everywhere. Find Calibration no longer ticks darks or bias with another gain when there are none with the right one, and says which gain is missing. Flats with the gain of the lights come before all others, also when lights are grouped with their flats, and frames of one night with different gains are kept apart. The frames table of a processing set no longer counts flats with another gain. Sets with another gain can still be chosen by hand.
- Darks and bias are matched by offset in the same way. A gain or offset that isn't recorded, as in older frames, fits any other.
- When a processing set has frames of one camera with different gains or offsets, Find Calibration says how to keep them apart in WBPP.
- With the Projects page turned on, each wish list in the Planner can belong to a profile of a computer. The Planner then suggests targets for its telescope and camera.
- Pages open faster, as each tab only loads its own data, when it's opened. The Configuration page no longer goes through all light frames every 5 seconds.
- The header shows only the logo, without the name beside it.

### Fixed

- In the Planner's framing, the sky lost its zoom after another tab was open.
- Exported horizons had walls that N.I.N.A. turned into slopes, because it keeps only one of two points at the same azimuth. They are now a hundredth of a degree apart. Export your horizons again and load them in N.I.N.A.

## v1.14.0

Changes since v1.13.1.

### Changed

- Imaging sessions and processing sets open as full pages instead of dialogs. Each has a browser tab of its own, which is used again for the next one you open. The pages have their own address, so you can bookmark them, and the lists in the other tabs follow the changes you make there. The menu on these pages goes back to the main tab if it's still open.

### Fixed

- The status menu in the list of processing sets went back to the old status for a moment after a change.
- The acquisition CSV counted every frame in the processing set when the PixInsight project no longer had the images that a final image was combined from. The number now comes from another version made from the same stacks, the masters in the set's `intermediate` folder, or WBPP's log. If none of them says which frames were stacked, Final Images shows a warning.

### Added

- Find Matching Frames on the page of a processing set: light frames that aren't in the set but point at the same place with the same camera angle, with a map, their quality, and a button to add them. Matches can be limited to those taken within 1 day to 1 year of the set's nearest night.
- Find Matching Frames works for sets without light frames, from the position of their final image. **Plate solve this set** finds the position when it isn't known yet.
- Find Matching Frames can also look for the panels of a mosaic around the set, up to 2×2, 3×3 or any size. Panels overlap by at least 10%, and those that only touch another panel are found too. They are shown on a map, with the filters, hours and quality of each, and can be added to the set or put in a new one.
- **Remove frames by quality** under each target of a processing set, with limits for star size, eccentricity and signal that you can change for that time. Only the links in the set's folder are removed.
- The frames table of a processing set shows how many bias, darks and flats fit each filter and exposure, in red where some light frames have none, and the size of the lights, of the calibration and of both. Sizes are estimated from the dimensions of the frames, and shared calibration files count once. Tick the lines to remove from the set.
- Links on the page of a processing set to search AstroBin for its target, and to open its position in Aladin and in the planner. Imaging sessions have the link to the planner too.
- Final Images shows how many frames WBPP left out and why, if its log is in the set's `intermediate/logs` folder.
- Clear Sky Charts in the planner, by Dark Dragons Astronomy (https://darkdragonsastro.com). They are off, and can be turned on for each location in North America on the Configuration page. The planner shows every hour of the chart with a score, and the overview also says GO, MAYBE or NO for now, tonight and tomorrow, by the same rules as in SkyDisplay, the night chart has cloud, transparency and seeing for each hour, and for a target it says how much of the usable time is clear. The scoring can be changed on the Configuration page. Charts that SkyDisplay's `forecast_verify` already collects are read from its database, without asking the website.
- Sky Tonight on the overview: sunset, darkness, sunrise, moonrise and moonset at your default location, with the Clear Sky Chart if it's on. The planner has the same for the location you choose.
- Locations are added and changed on the Configuration page. The planner only has the choice of location and horizon.
- Horizons in the planner. Draw them by clicking on a chart, paste their points, or read N.I.N.A.'s custom horizon files, and export them for N.I.N.A., as many as you like for each location, for example one for each pier. The hours, seasons and suggestions then leave out the times when trees or buildings are in the way, and the night chart shows them. Each horizon can have an offset, for targets that must be some degrees above it, and can be used together with the lowest altitude or in its place. Without a horizon, the lowest altitude is the same all around, as before.

## v1.13.1

Changes since v1.13.0.

### Fixed

- Before noon the planner started with yesterday's date. It now starts with today's.

### Changed

- The planner can also show earlier nights. Use the arrow or the date above the night chart.

## v1.13.0

Changes since v1.12.0.

### Before you update

- Run `pip install -r requirements.txt`. astropy moves to 8.0.3, because parts of the old version don't load with the current numpy.

### Added

- **Cameras and telescopes are kept in the catalog.** What you change, add or delete on the Equipment page now applies to the next import and stays. The first start takes over what is in `cameras.json` and `telescopes.json`. After that the two files are no longer used, and a later version will leave them out. A camera or telescope that files were taken with can't be deleted.
- The Imaging Sessions and Processing Sets pages can be searched by ID, or by part of one.
- **Planner**: choose a target and see the usable hours in each night of the year, when it is in season, and the altitudes of the target and the moon in any night. It uses your location, and your own limits for altitude, darkness, hours and the moon. The Sky Map opens it for a target with **When can I image it?**
- **Suggestions** in the planner: targets you haven't imaged yet that fit the frame of your camera and telescope, are up for long enough in the next 30 nights or a month you choose, and aren't too faint. You can also choose the catalogs: Messier, NGC, IC, Sharpless, Barnard or Lynds. Each has a picture from the Digitized Sky Survey with your frame, and a link to search AstroBin. AstroCat gets the pictures from the CDS in Strasbourg, which sees only the position and size, and keeps them.
- **Frame it** in the planner shows the frame of a telescope and camera on the sky survey. Turn it, drag it into place, and click the coordinates or the angle to copy them for N.I.N.A. For a **mosaic**, choose the panels across and down and how much they overlap, and it lists the center and rotation of each panel. It uses Aladin Lite by the CDS, which AstroCat downloads the first time. AstroCat also gets the parts of the survey you look at, and keeps them.
- **Locations** in the planner: choose where to plan for, and add, name and change places. The first one, and the default, comes from the headers of your latest light frames.
- **Wish lists** in the planner, for example one for each rig: add suggestions or targets you framed, open them again later, and export a list as a CSV file for the bulk import of Target Scheduler in N.I.N.A. The framing view exports a single target. Each panel of a mosaic is a target of its own, with its rotation.
- **Star fields** in the framing view: a synthetic FITS file of the frame, or of each panel of a mosaic, to plate solve and point the telescope with. They are drawn from the Tycho-2 and 5200 index files of an astrometry.net server on the same computer, and the links only show if it has them.
- The windows of imaging sessions and processing sets show the frame on the sky survey, the target's altitude during the night with the light frames marked, and the nights within the target's season.
- A target's frames in the processing set window are now in a table, with how many of each filter and exposure are flagged, how many were **used in the final image**, and the hours. The used columns appear when the PixInsight project or the image lists its frames.

### Changed

- The list of flagged frames in the Quality section is folded until you open it.
- The Equipment page shows cameras, telescopes and filters in the same kind of table, which can be sorted by any column. Click the first column to edit. **Delete** is now in the form and asks again, and a small arrow icon opens the AstroBin page.
- The tables have a column for the manufacturer, and filters have a field of their own for it. The first start fills it in from the filters' names for the usual brands.
- Cameras, telescopes and filters show their light frames and hours in the table. The form also shows the imaging sessions, targets, dates, the targets with the most hours, and the calibration frames.
- An imaging session's details say "(calibration only)" beside a processing set that uses none of its light frames.
- Frames are flagged for a weak signal below 50% of the best quarter instead of 40%, which is closer to what WBPP leaves out. Limits that you saved yourself stay as they are.

### Fixed

- A target is only shown as Finished or Processing when its own light frames are in a processing set. Before, a set without files counted if it was named after the target.
- Buttons in the older dialogs and on the Files, Operations and Configuration pages looked like plain text. They now match the rest of the site, and so do the page buttons under the lists.
- The frames used in a final image weren't found when its exposures were combined with HDRComposition or from masters saved under another name. AstroCat now follows those images back through the project, and the notes include their steps.
- On a phone, the Files page and its dialogs ran off the right side, and the buttons at the bottom of the session and set windows were squeezed.

## v1.12.0

Changes since v1.11.0.

### Before you update

- Run `pip install -r requirements.txt`. Without the new package `sep`, new frames aren't measured.
- Run `python migrations/add_rotator_angle.py <database> --apply` to read the camera angle of the files you already have. It takes a few minutes and only reads your FITS files. Without it, flats are matched by date only.
- Optional: `python migrations/set_up_filters.py <database> <filters.json>` shows how a list of your filters would tidy the filter names in the catalog, and `--apply` saves it. Without it, the new list of filters starts with the names you have now.

### Added

- **Final Images** in the processing set window lists each final image. **Copy acquisition CSV** copies the details to paste into AstroBin's import, with the nights, filters, exposures, calibration, sky brightness, star size and temperature. It counts only the frames that PixInsight stacked when the project or the image lists them, and otherwise suggests exposures for you to check.
- **Processing history**: AstroCat reads what was done to each final image from the PixInsight project in the set's `intermediate` folder, or from the XISF file. It puts the steps in the set's notes, with an entry for each image, and writes a short description to copy to AstroBin. Your own text in the notes stays. For a file without a history, such as a JPG, choose the image in the project once.
- The Equipment page shows each camera's make, type and details from `cameras.json`. Before, every camera was shown as a CMOS, and its notes as its brand. The pixel size of the EOS RP is corrected to 5.76 µm.
- Tidier forms for cameras, telescopes and filters on the Equipment page, which also lists the details of each telescope. Filters can have details too, such as the passband.
- Telescopes, lenses and cameras can have their **AstroBin ID**, with a link to the page there. Enter it on the Equipment page.
- **A new Filters page**, under Equipment. Each filter has a plain name, such as L, its brand and model, its AstroBin ID with a link to its page there, and the names it has in FITS headers. Pages, notes and new folders use the plain name. When a processing set mixes two filters with the same name, it says which is which.
- **New light frames are measured in the background** after an import: star size and roundness, signal and noise, and the sky. The footer shows the progress.
- **Quality** in the imaging session and processing set windows shows the star size, eccentricity and signal of each target's light frames: by filter, in a graph of every frame, and in a list of the frames that stand out. Frames are compared with your others of the same target, equipment, filter and exposure. Flags never remove anything. The limits are on the Configuration page, which shows how many frames they flag.
- **Add imaging sessions to a processing set** from their cards. Use **Add to set** on one card, or tick several, also across pages. Then choose which targets and filters to add, and a new or existing set.
- The processing set window lists the hours of each framing, by filter, and the imaging sessions in it. Tick sessions to **remove their light frames from the set**. Calibration that nothing else in the set needs goes with them. Your original files are never touched.
- **Find Calibration** lets you choose individual sets, and shows which flats each imaging session gets. The best sets are ticked, with a matching gain preferred for darks and bias. Those already in the processing set are marked, and the other darks and bias that fit are listed too. Imaging sessions with no flats within 90 days are pointed out, and you can choose other flats for any of them. A different gain or camera angle is flagged. Flats at the same camera angle are preferred when they are within 30 days, with the same gain and binning.
- Targets show how many of their hours are used in processing sets. **Unused** marks those with no processing set, and **New data** those with a session from the last 30 days that isn't used yet. You can filter by both, and imaging sessions show **New data** too.
- The processing set window shows a large picture. Its objects are labeled too: the final image's position comes from PixInsight's solution, or else from the astrometry server. The card image moved to the set's summary, with a link to change it.
- If the light frames of a processing set are framed in more than one way, a map shows how they overlap. Point at a frame on the map or in the list to mark it in both.
- **Save position in the XISF file** writes a final image's position into its header, in the form PixInsight uses. This is only done when you press the button.
- Click a solved image's center or rotation in the session windows to copy it, to frame the target the same way again in N.I.N.A. or another program
- **Plate solving**, which is optional. Enter the address of an astrometry server on the Configuration page, and AstroCat finds out exactly where your frames point. It solves one frame of each target in each imaging session, in the background. The imaging session window then labels the objects in the picture and lists them, with the directions of north and east, the field size, the scale and the rotation. Session cards name the main objects in the frame.
- The imaging session window shows a picture and a table of filters for each target, and whether its lights are used.
- A partial backup in the processing set window is now a button that finishes it.

### Changed

- Flats are matched on the filter itself, so flats from one L filter are never offered for lights from another. Spelling and capital letters no longer keep them apart.
- A file with an unknown filter name waits in the review queue until you choose which filter it is. The list of filters is now kept in the catalog, and a change applies to the next import. `filters.json` and `astrobin_filters.json` only fill the list the first time. The page for matching AstroBin filters is gone.
- **Processing sessions are now called processing sets**, so they aren't confused with imaging sessions. On the command line use `processing-set`, `list processing-sets`, `--processing-set` and `--all-sets`. The old names still work, with a note, and will be removed in a later version. IDs, folders and web addresses stay the same.
- Removing a target from a processing set now keeps calibration that never fitted the target, and also removes flats that only its lights used.
- Flats taken at different camera angles in one night are now separate sets, with separate `FLATSET` folders for WBPP.
- **Deleting a processing set** has moved from the session cards to the bottom of the set's window. It shows what would be lost and asks for the set's name. Its files and notes are now kept unless you tick them.
- The buttons for a target in the imaging session window now say **New Set** and **Add to Existing Set**
- **Calibration Scoring** shows one row for each group of lights, with problems first. Open a row for the details.
- `Escape` closes the dialog on top, in every dialog on the main page.
- A processing set without an AstroBin link shows an empty field for it.

### Fixed

- Filters couldn't be edited or deleted on the Equipment page, and deleted ones came back after a restart.
- A scan could now and then freeze, which held up imports until the server was restarted. The names of files that can't be read are now in the log.
- The commands `processing-set add-files` and `processing-set notes` no longer end with an error
- The Find Calibration dialog opened underneath the page header.
- Find Calibration couldn't add files to a session that wasn't on the current page of the list.
- `python main.py processing-session delete` always failed.

## v1.11.0

Changes since v1.10.0.

### Before you update

- Run `python migrations/fix_target_positions.py <database>` to see which positions need correcting, then again with `--apply`. It copies the database first, and only reads your FITS files. Until then, some targets are in the wrong place on the sky map.

### Added

- **Sky map.** Every target you have imaged on a star chart, flat or round, with the Milky Way and the ecliptic. Click a target for its hours, dates, filters and sessions. It has zoom and a full screen view.
- **Targets page.** Every target with a picture, its hours and when you last imaged it.
- **Thumbnails.** Processing sessions show their newest final image, or another that you choose with **Change image** in the session window. Everything else shows a light frame.
- **Find unprocessed data.** On Imaging Sessions, **Used in processing** shows sessions that are not used, partly used or used, together with the other filters. It also adds up the hours not used.
- Session cards show integration time, frame counts, hours per filter and targets. Imaging sessions list the processing sessions that use them. Processing sessions can be filtered by target, and link to their AstroBin page, which you can add in the session window.

### Changed

- **New Overview page**, in place of the Dashboard. It adds the sky map, hours by month, a calendar of nights and your latest targets. Integration time and target counts are now one list, by year, telescope, camera or rig.
- The main pages are links at the top of the page on wide screens.

### Removed

- The `pygal` package is no longer needed.

### Fixed

- Right ascension was saved in hours for some files and in degrees for others. New files are always saved in degrees.
- The status control on processing session cards did nothing.

## v1.10.0

Changes since v1.9.0.

### Before you update

- Run `pip install -r requirements.txt`, because passkeys need new packages. Then restart the service.
- Open the web interface right after restarting and create your login.
- If you open the Database Browser directly on port 8081, its address now ends with `/db-browser/`.
- Scripts and WebDAV programs that use port 8000 without a browser now get a "Please log in" error.

### Added

- **Login.** The web interface now needs a username and password, including the database browser, WebDAV and S3 pages. The user icon at the top of each page has your account settings and "Log out". The Account page lists the browsers you are logged in on, and can rename them or log them out. A login lasts 30 days after its last use, and at most 60 days. If you forget it, run `python main.py user reset-password`.
- **Passkeys.** Log in with your fingerprint, face, PIN or security key. AstroCat offers to add one when you create your login. Add and remove passkeys later on the Account page, or with `python main.py user list-passkeys` and `remove-passkeys`. They need HTTPS.
- **S3 setup in the web interface.** **Set Up** on the S3 page helps you create an access key, creates or connects a bucket, adds the storage rules and tests everything. You no longer need the AWS command line or `s3_config.json`. The key is kept in the server's AWS credentials file and never shown again. Existing setups keep working as they are.
- **S3 settings in the web interface.** Choose when raw and processed files move to cheaper storage, how long thawed copies are kept, the temporary folder and the number of upload connections. Changes, including turning S3 backup on or off, apply without a restart.
- Backup Health can add missing storage rules, and warns if some backups are in another bucket.

### Security

- AstroCat warns you if other users of the server can open the database file, which now holds your password hash. New databases, and the temporary copy made for a backup, are only for your own user.
- Other websites open in your browser can no longer read from AstroCat or send it commands.
- A crafted link to the S3 page could run scripts from another website. The page now only loads its own.
- A link on another website could run SQL in the database browser, and change or delete data. It now only accepts queries from AstroCat's own pages.

### Changed

- **New dashboard layout.** New imaging sessions are at the top, in a compact table, next to a **Backup Health** card that shows whether anything needs backing up or validating. The file counts are now a card beside Imaging Sessions, Processing Sessions and File Management.

### Removed

- S3 settings that never did anything: compression, retries, email, bandwidth limit, archive size and logging. They are removed from `s3_config.json` the next time you save a setting.

### Fixed

- **The Database Browser works again.** Opening a table, running a query and editing a row gave "Not Found". It also no longer stops responding after many pages. ([#53](https://github.com/smartc/astro_cat/issues/53))
- The S3 page loads even if the bucket can't be reached, so you can fix the settings.
- `configure-lifecycle`, `show-lifecycle` and `init-config` failed. `configure-lifecycle` now also keeps the bucket's other rules. Its `--raw-days`, `--processed-days` and `--database-days` options are gone.
- Raw backups checked for free space on the wrong drive if the temporary folder was a relative path.
- **Importing no longer overwrites library files.** A second batch for the same target, filter and date restarted its numbering at 0001 and replaced the earlier files. Numbering now continues, and an existing file is never overwritten. ([#33](https://github.com/smartc/astro_cat/issues/33))
- **Automatic import tries again after a failure.** Files from a failed import, or already waiting when the app started, were never picked up. ([#34](https://github.com/smartc/astro_cat/issues/34))
- Automatic import now follows the "ignore files newer than" setting, and leaves those files out completely until they are old enough.
- If a file can't be moved into the library, it stays in quarantine unchanged.
- Bad or duplicate files with the same name no longer replace each other in the `Bad` and `Duplicates` folders.
- The main menu closes when you click outside it or press Escape.
- Ctrl+C now works at once when a command is waiting for an answer. Before, it did nothing until you pressed Enter.
- A newly installed service waits for its data drives. To add this to an existing service, run `sudo ./install_service.sh` again, then `sudo systemctl restart astro_cat`.
- Orange text and backgrounds, such as the Quarantine count on the dashboard, were missing their color.

## v1.9.0

Changes since v1.8.0.

### Before you update

- Restart the service after updating.
- If your AWS user has a custom policy, add `s3:RestoreObject` for restoring backups and `s3:GetLifecycleConfiguration` for the health checks. `AmazonS3FullAccess` already includes both.
- Make a new database backup, because older ones could miss recent changes (see "Fixed" below).

### Added

- **Restore backups from S3**, on the S3 page or with `python -m s3_backup.cli restore`. Find a backup, see the cost and request it from Deep Archive, have it downloaded when it is ready, browse its files, and put missing files back in the library without overwriting anything.
- **Stop button for S3 backups.** What is already uploaded is kept, the upload in progress is discarded, and the next backup picks up the rest.
- **Validate Backups** on the S3 page compares S3, your local files and the database. It finds missing backups, files in S3 without a record, notes and raw sessions that changed since they were backed up, missing FITS files, and an outdated or damaged database backup. Changed raw sessions can be backed up again or ignored from the results. Tick **Save log** to keep a copy of the results in `Validation_Logs`, next to the image library.
- **Backup Health** on the S3 page replaces the Temporary Storage card. It checks the S3 connection, the storage rules in S3, whether raw, intermediate and final files are backed up, temporary space and leftover files, compression, and the result of the last validation.
- **Database backup status** on the S3 page, showing when the database was last backed up and whether sessions have been uploaded since.
- **Processed files are checked for changes** at the start of each processed file backup, or with **Validate Backups** on the S3 page. Moved and renamed files keep their backup, and entries for deleted files are removed. Files deleted locally stay in S3 and are listed on the page, where you can delete them one by one.
- Old database backups are deleted after each new one, keeping the newest 10 and anything less than 30 days old. Set both limits under **Backup retention settings** on the database card of the S3 page.

### Changed

- Costs on the S3 page and in `estimate-costs` use AWS's current prices for your region, downloaded weekly from their public price list. **Edit prices** on the S3 page lets you use your own instead, and links to AWS's price lists let you verify them.
- S3 backup progress shows the live upload speed and the amount uploaded. Backups of processed files show the total to upload, and their progress and time left are based on size instead of the number of sessions.

### Fixed

- **# Not in S3** on the S3 page counted sessions, and left out sessions with any processed file in S3. It now counts files.
- The S3 page stayed unavailable if AWS could not be reached when astro_cat started, for example right after a reboot. It now starts again by itself.
- The cost of processed files on the S3 page was several times too high, because it used the price of Standard storage.
- `estimate-costs` failed unless you gave it a size.
- PixInsight projects inside other folders are now cataloged and backed up whole. Before, only the small `.xosm` file was backed up, without its `.data` folder.
- Projects changed after their first backup are now backed up again.
- Processed files with the same name in different folders of a session no longer overwrite each other in S3. New uploads keep their folder names.
- **Database backups could miss recent changes.** They now include everything, and a damaged database is reported instead of being uploaded.
- Temporary archives are deleted when an S3 upload fails, and the **Clean Up** button on the S3 page now works.

## v1.8.0

Changes since v1.7.0.

### Before you update

- **Python 3.12 or newer is now required** (3.13 recommended). If your virtual environment uses an older version, rename or remove `venv` and create a new one with `python3.13 -m venv venv`.
- Run `pip install -r requirements.txt`, then restart the service.
- New database columns are added automatically on startup.
- Existing processing sessions keep their folders. Converting one to the new layout is optional (see "Flat grouping" below).

### Added

- **Flat grouping for WBPP.** New processing sessions store each light next to its flats in `raw/FLATSET_<date>`, so PixInsight can match them with a `FLATSET` grouping keyword. **Group by Flats** in the session details converts an existing session, with a preview first.
- **Imaging session search** by target, camera, telescope, filter, frame type and date. Each choice narrows the others.
- **Learned camera matching.** Identifying a camera in the review queue teaches astro_cat to recognize it in later files.
- **Adopted sessions.** Processing sessions without files, such as projects that predate astro_cat, can be kept out of orphan cleanup.
- **Repair links** reconnects processing sessions to catalog records that were re-created.
- Review queue fixes for exposure and focal length, plus "mark as bad" and "validate now".
- **S3 backup progress.** The S3 page shows sessions finished, failures, the current session, upload speed and a rough time left.
- ToupTek SkyEye26AM Plus camera and ToupTek filters.

### Changed

- Moved to Python 3.13, with Pillow 13 and NumPy 2.5.
- **Flats are matched night by night.** Each night uses its own flats, or the closest within 90 days. Previously, one set could be chosen for several nights, leaving out flats taken on the others.
- The calibration table lists every session with calibration frames and no longer has a Lights column.
- The dashboard and review queue now use the same rules, so their counts agree.
- Files scoring exactly 95 can now be migrated.
- WebDAV session details no longer include separate `lights` and `flats` addresses, because grouped sessions have several of each.

### Fixed

- Adding calibration frames failed with "Files not found: set()" when a file was suggested twice.
- Removing an object from a processing session left its links in the folder.
- Uploading raw sessions with `s3_backup.cli upload`, or one at a time from the S3 page, crashed before sending anything.
- Re-uploading a session failed when saving the backup record.
- The S3 page reported "Backup timeout" after 10 minutes although the backup was still running, and a second backup could be started on top of it.
- The Restart button on the Configuration page did nothing.
- Files without site coordinates always used UTC-6 to work out the observing night. They now use the computer's time zone.
- Calibration dates could show one day early.
- Pages could appear blank after an update because the browser was using old scripts.
- Cameras that share a sensor size could be mistaken for each other.
- Mono cameras were scored as color.
- Deleting bad or duplicate files left their catalog records behind.

### Security

- Updated dependencies with known vulnerabilities, including Pillow.
- JPEG metadata is now read only from genuine JPEG files.
