# v1 screens

The screens of NotLost v1, what each shows, its actions, its states and where it leads. It is the
screen map the approved prototype was built from; web implementation Tasks cite its sections.
Behaviour comes from the domain docs it links; this doc says only how the screens show it.

All screens use `@notlost/design-system` ([design-system.md](design-system.md)) and nothing else.
Every term on screen comes from the domain specs and glossaries.

## Frame and navigation

Every screen but Sign in sits in the admin `AppShell`:

- **Sidebar:** Overview, Disks, Sync jobs, Run history, Audit log. Run history carries the count of
  unseen notices.
- **Top bar:** breadcrumbs, the theme switch, and the account menu with Sign out, which leads to
  Sign in.
- **Page:** `PageHeader` (title, state badge, description, one primary action, tabs), then cards.
  Detail pages use a 2:1 grid with the details column on the right.

```text
Sign in ──► Overview
Overview ──► Disk, Run, Job, Add disk
Disks ──► Add disk (dialog) ──► Disk
      └─► Disk › Files, Disk › Snapshots, Disk › Settings (row menu)
Disk: Overview │ Sync jobs │ Snapshots │ Files │ Settings   (link tabs)
  Overview ──► Run (queue, recent runs)
  Sync jobs ──► Job, Create sync job
  Snapshots ──► Files in that snapshot, in the same scope (Browse)
  Files ──► Run (while a run is in progress)
Sync jobs ──► Job ──► Edit sync job, Run
          └─► Create sync job
Run history ──► Run ──► Job, Disk (when a disk problem caused the failure)
Audit log
```

### Notices

A run that failed, was skipped, or succeeded with a warning is a **notice** until it is marked seen
([sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[snapshots 0004](../snapshots/decisions/0004-scope-versions-and-failures.md)). Notices show as alerts
on the Overview and the Job, as a **New** badge beside the run's status in Disks, Disk › Overview,
Sync jobs and Run history, and as the count on Run history in the sidebar.

### States shared by every screen

- **Loading:** the page header stays, and a card shows a spinning `loader-circle` icon with one line
  saying what is loading ("Loading disks…"). The design system has no Skeleton yet.
- **Error:** the page header stays, and a danger `Alert` says what failed and why, with a
  **Try again** button that reloads the screen.
- **Empty:** an `EmptyState` says why the list is empty and offers the action that fills it.
- **Disk asleep:** a screen that needs the disk awake says so and offers **Wake disk**. Opening a
  screen never wakes a disk ([browse 0002](../browse/decisions/0002-waking-leases-and-open-streams.md)).

Times are the host's time zone in lists and details, and UTC in the audit log. A missing value is an
em dash.

## Sign in

`/sign-in`. [platform 0001](../platform/decisions/0001-access-and-sign-in.md),
[platform 0005](../platform/decisions/0005-management-command.md).

- **Purpose:** the one admin signs in.
- **Shows:** `AuthLayout` with a password field only (there is one admin, so no user name), and a
  footer: "Forgot the password? On the server, run `sudo notlost reset-admin`". The first password is
  set the same way, so there is no first-run screen.
- **Actions:** Sign in.
- **States:** default; wrong password (field error with the tries left); too many attempts (warning
  alert, field and button disabled until the pause ends); signing in (button busy).
- **Leads to:** Overview.

## Overview

`/`. [sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[sync 0007](../sync/decisions/0007-nas-sync-import.md),
[platform 0011](../platform/decisions/0011-live-run-progress.md).

- **Purpose:** what needs attention now, and every disk at a glance.
- **Shows:** the notices across the top, then a 2:1 grid: Running now and Schedule on the left, Next
  scheduled runs and the disks on the right. On a narrow screen the columns stack.
  - one alert per [notice](#notices): danger for a failed run, warning for a skipped run or a
    warning. It shows the newest 50 (`GET /api/runs?filter=notices`); past them, a line says how
    many more there are, with a link to Run history;
  - **Running now:** one block per disk with a queued or running run: the run in progress with the
    same live progress as [Run](#run), fed by the runs stream, and under it "Next in queue", that
    disk's queued runs in the order they run;
  - **Schedule:** the [schedule timeline](#schedule-timeline) for every disk, Day by default. Empty,
    it links to Sync jobs;
  - **Next scheduled runs:** the next 5, with job, disk and time in the host's time zone. A time
    that has passed drops off at once; the list is asked for again when a run ends, a job changes
    and every minute. Empty, it says "No scheduled runs" with a link to Sync jobs;
  - under it, the disks as one column of cards: each with its state badge, pool space
    (`QuotaMeter`, or an em dash when the pool was never read), queue, last run and next run, from
    the same sources as the Disks table. It shows what the server last saw and never wakes a disk.
    Beside the state badge, a **Health** icon toned by the disk's last SMART read (Healthy, Check
    soon, Replace soon, Unknown, or a shield for Not read yet), with "Health: Healthy, read 2 h ago"
    as its tooltip; it opens the [health dialog](#disk-health-dialog). The card's list has a Health
    row with the same status as a badge.
- **Actions:** Add disk; Mark seen on each notice, and Run again on a failed or skipped one whose
  job still exists; open a run, a job or a disk. Run again starts the job with the run's own Dry
  run choice and without Keep awake; when the job is already queued or running, the notice offers
  Open run instead. A notice caused by a disk problem links to the disk to resolve it (such as
  Import anyway).
- **States:** default; all quiet (no notices, nothing queued or running: a success alert naming the
  next scheduled run); no disks yet (Add disk, and a "Moving from nas-sync?" card with the
  `sudo notlost migrate-nas-sync <config.json>` command to copy); loading; error (Try again asks
  for everything again; when only the scheduled runs fail, their card shows the error with Try
  again and the rest of the page stays). While a stream is down, the page polls.
- **Leads to:** Run, Job, Disk, Add disk.

## Disks

`/disks`. [devices spec](../devices/spec.md).

- **Purpose:** every USB backup disk.
- **Shows:** a table of Disk (label and model), State, Pool, Space, Queue, Last run (with the New
  badge of a notice) and Next run. The State column shows the power state (Asleep, Waking, Awake,
  Going to sleep) or, when the disk has one, its problem (such as Pool in use by another system).
- **Actions:** Add disk; open a disk; a row menu with Browse files, View snapshots and Settings.
- **States:** default; no disks yet; loading; error.
- **Leads to:** Add disk, Disk and its tabs.

## Add disk

`/disks/new`, a dialog over Disks.
[devices 0001](../devices/decisions/0001-adding-and-recognising-disks.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md).

- **Purpose:** add a USB disk the server sees, so jobs can copy to it.
- **Shows:** the USB disks the host sees (model, serial, port, size); disks already added are shown
  disabled as "Added as Backup A". A Label field.
- **Actions:** Add disk, which wakes the disk once to read its pool and fingerprint; Cancel.
- **States:**
  - pick a disk;
  - disk with no serial: an info alert that it is recognised by vendor, product and USB port and
    checked by pool GUID, and that moving it to another port asks for a confirmation;
  - reading the disk: the steps (waking, waiting for the pool, finding the pool);
  - pool found: the pool's name and GUID, with Create sync job and Open disk;
  - no pool found, and more than one pool: both refused with their reason;
  - no new disk found;
  - error.
- **Leads to:** Disk, Create sync job, or back to Disks.

## Disk

`/disks/:diskId` and its link tabs: Overview, Sync jobs, Snapshots, Files, Settings. The header
shows the disk's label, its state badge, and its model and pool.

### Disk › Overview

[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md),
[devices 0003](../devices/decisions/0003-pool-import.md),
[devices 0004](../devices/decisions/0004-operation-queue-and-leases.md),
[browse 0002](../browse/decisions/0002-waking-leases-and-open-streams.md),
[browse 0005](../browse/decisions/0005-encrypted-disks-and-snapshot-view.md).

- **Purpose:** the disk's power, what keeps it awake, its queue and its identity. Wake and sleep by
  hand.
- **Shows:**
  - **Power** card: the state, and **What keeps it awake**: the run in progress, a browse session,
    or a wake by hand, each with until when;
  - **Queue:** the run in progress and the queued runs, in order;
  - **Recent runs,** with the New badge of a notice;
  - **Space & health:** the pool's space (`QuotaMeter`), then the disk's health: its status icon
    and label, when it was read, the server's reasons when it isn't Healthy, and in short its
    temperature, how long it has been powered on and its bad sectors (reallocated, pending and
    uncorrectable together; life used for an NVMe disk). **Show SMART details** opens the
    [health dialog](#disk-health-dialog). Like the space, it shows the last read while the disk
    sleeps, and says so; never read, it says the health is read when the disk next wakes;
  - **Details:** pool, GUID, fingerprint (vendor:product:serial), USB port, sleep setting,
    retention, last woken and next run.
- **Actions:**
  - **Wake disk** keeps the disk awake like a browse session (see
    [devices 0004](../devices/decisions/0004-operation-queue-and-leases.md)).
  - **Sleep disk** is disabled with its reason while a run is queued or running. While a browse
    session is open it asks "End browsing and sleep?" first.
  - **Cancel run** on a queued run, after a confirm dialog.
- **States:** run in progress; awake, browsing; asleep; waking (an indeterminate bar, the time so far
  against the wait limit, and the steps); going to sleep (unmount, export, power down); disk not
  ready; pool in use by another system (**Import anyway**: a danger dialog that needs a "No other
  system is using this pool" tick, and says the action goes to the audit log); export failed (the
  disk stays awake); not found (unplugged); which disk (two disks with no serial: pick one by port);
  locked (encrypted, which v1 doesn't unlock); loading; error.
- **Leads to:** Run, Disk › Files (the browse session).

#### Disk health dialog

[Devices 0005](../devices/decisions/0005-disk-health.md) (SMART health). "Disk health (SMART)", opened from the
Overview card's Health icon and the disk page's Show SMART details.

- **Shows:** the status as a large toned icon with its label (Healthy, Check soon, Replace soon,
  Unknown) and a sentence on what it means and what to do; "Read 2 h ago", with a note while the
  disk is asleep that the values are from its last read; the server's reasons in an alert when the
  status is Check soon or Replace soon; the key facts the report has, each with a one-line plain
  explanation and toned when out of the normal (temperature, powered on for, power cycles,
  reallocated, pending and uncorrectable sectors, connection errors, last self-test, and for NVMe
  life used, spare left and media errors); **All SMART attributes** folded away (ID, Attribute,
  Value, Worst, Threshold, Raw; an attribute failing now or before is marked, and pre-fail ones
  are noted); then the model, serial and firmware.
- **States:** Unknown says why the read gave no SMART data; Not read yet says so. Both say the
  health is read when the disk next wakes.

### Disk › Sync jobs

[sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md).

- **Purpose:** the jobs that copy to this disk; they share its queue and run one at a time.
- **Shows:** the [schedule timeline](#schedule-timeline) for this disk alone (one lane, no lane
  label), Week by default, then the same table as [Sync jobs](#sync-jobs), for this disk only.
- **Actions:** New sync job, and the row actions of Sync jobs.
- **States:** default; empty.
- **Leads to:** Job, Create sync job.

### Disk › Snapshots

[snapshots spec](../snapshots/spec.md), [snapshots 0001](../snapshots/decisions/0001-engine-creation-and-naming.md)
to [0005](../snapshots/decisions/0005-snapshots-per-dataset.md),
[browse 0006](../browse/decisions/0006-dataset-scope.md); mock:
[per-dataset-snapshots.html](per-dataset-snapshots.html).

`/disks/:diskId/snapshots?dataset=<full dataset name>`; without `dataset` it is the whole disk.

- **Purpose:** the disk's snapshots, for the whole disk or one dataset, and how many each dataset
  keeps.
- **Shows:**
  - a toolbar above the card with the **Scope** `SelectMenu`: **Whole disk** first ("Every dataset,
    snapshots grouped by name"), then every filesystem and volume of the pool in `zfs list` order.
    Each option's label is the dataset's path below the pool (the pool's name for the root dataset),
    and its second line is the snapshot count, the retention ("Own retention", "Retention from
    `backups`", "Disk retention") and the jobs it is the target of, or "Volume" for a volume. While the
    disk is asleep the picker is disabled, with "Wake the disk to choose a dataset";
  - the **Snapshots** card. Its subtitle says the retention of the scope: "Disk retention: 7 days,
    4 weeks, 6 months · 2 datasets have their own" for the whole disk; "Keeps 7 days, 4 weeks,
    6 months, 2 years · own retention" or "… · from `backups`" or "… · disk retention" for a dataset;
  - a table with a select column, Snapshot (label above the mono name), Kind (Automatic, Manual,
    Other), **Datasets** (whole disk only: how many datasets hold the name, with a `Tooltip` listing
    them), Created, Used, Referenced and Status (Protected, **Partly protected** (whole disk only,
    "Protected on 2 of 4 datasets"), Being viewed, or "Another tag, can't release").
  - **Used** is shown as ZFS reports it, with a hint that it changes when neighbouring snapshots are
    removed. The removal dialog shows the real space freed, from the dry run.
  - Any snapshot that isn't held and isn't being viewed can be selected, Other ones included. In the
    whole disk a name is selectable only when none of its datasets holds it or views it.
- **Actions:** each acts on the scope: every dataset holding the name in the whole disk, the one
  dataset otherwise. The dialogs say which, as "on 4 datasets" or "on `backups`".
  - **Take snapshot:** a dialog with a **Dataset** `SelectMenu` and an optional label; it needs the
    disk awake. In a dataset scope the dataset is filled in; in the whole disk it starts empty and
    is required. The field's hint says the snapshot also covers the datasets below it, by count. The
    whole disk has no snapshot of its own; picking the root dataset covers the pool.
  - **Remove selected:** a danger dialog with the dry-run list, one row per `dataset@name`, and the
    space freed, confirmed with "Remove snapshots". When the selection holds Other snapshots, the
    dialog lists them under "Not made by NotLost" with a warning that another tool, such as sanoid,
    may rely on them, and "Remove snapshots" stays disabled until the **"Remove snapshots NotLost
    didn't make"** tick is set.
  - **Protect selected**, and **Protect** and **Unprotect** per row (Unprotect asks first). For an
    Other snapshot both ask first: "Protect `autosnap_…`?" says NotLost didn't make it and that the
    hold also stops the tool that made it from removing it, until it is unprotected.
  - **Edit retention:** in the whole disk, the disk's policy; in a dataset scope, that dataset's.
    Four counts: days, weeks, months and years. A dataset's dialog has a `RadioGroup`: **Use the
    parent's** (naming where it comes from and its counts, read-only) or **Its own** (the four
    inputs, starting from the inherited counts). The root dataset's dialog is the disk's. The disk's
    policy is stored by NotLost, so it can be edited while the disk is asleep; a dataset's needs the
    disk awake. Lowering any count, or going back to a parent's with lower counts, lists the
    `dataset@name` the next prune would remove in this dataset and the datasets inheriting from it,
    with the space, and makes Save a danger button; while the disk is asleep the dialog says that
    list can't be shown.
  - **Browse:** opens Disk › Files in that snapshot, in the same scope: the whole disk for a
    whole-disk row, that dataset for a dataset row. Volumes have no Browse.
- **States:** default (whole disk); dataset scope; dataset scope of a volume (no Browse); asleep
  (Wake disk to list them; Edit retention still edits the disk's); no snapshots ("No snapshots of
  `backups` yet", with Take snapshot); dataset no longer on the pool (an alert with **Show the whole
  disk**); take snapshot failed, removal failed and protect failed (ZFS's message per
  `dataset@name` on the row or in an alert, with Try again); loading; error.
- **Leads to:** Disk › Files.

### Disk › Files

[browse spec](../browse/spec.md), [browse 0001](../browse/decisions/0001-reading-files-through-the-helper.md)
to [0006](../browse/decisions/0006-dataset-scope.md).

`/disks/:diskId/files?dataset=&snapshot=&path=`; without `dataset` it is the whole disk.

- **Purpose:** browse the whole disk or one dataset, live or inside one snapshot, and download
  single files.
- **Shows:**
  - a toolbar with the **Scope** `SelectMenu` (Whole disk, then the mounted filesystems by their
    path below the pool, each with its snapshot count), the **View** menu (Live, or one snapshot by
    date, label and name: every name on the pool for the whole disk, the dataset's own for a
    dataset) and breadcrumbs of the path from the scope's root (the pool's name, or the dataset's);
  - in a snapshot, a "Snapshot view" strip naming `dataset@name` in a dataset scope, or the name in
    the whole disk, with **Back to live**;
  - the browse session alert: until when it keeps the disk awake, with **End browsing**;
  - a table of Name, Type, Size and Modified, with a Download button per file, in pages. Datasets
    show as folders with a Dataset badge, and in the whole disk a **Browse dataset** button.
    Symbolic links show their target, special files and unreadable entries show a badge, and names
    that aren't UTF-8 are shown escaped. None of these can be downloaded; the disabled button says
    why.
- **Actions:** switch scope (opens its root, live); open a folder; Browse dataset; switch view;
  Download a file; End browsing.
- **States:** whole disk, live; whole disk, snapshot view; dataset scope, live; dataset scope,
  snapshot view; a dataset that doesn't have that snapshot ("Not in this snapshot", an
  `EmptyState` listing the datasets below it that do, each a button that opens it at its path,
  or "No dataset below it has this snapshot either"); dataset no longer mounted (an alert with
  **Show the whole disk**); snapshots can't be opened because the dataset's `snapdir` is disabled
  (the host's error, and Back to live); asleep (Wake disk to browse); waking; run in progress (a
  notice that files may change while the run copies, with View run); session ended (the disk then
  sleeps as its sleep setting says); over the listing limit (the first entries, unsorted); empty
  folder; locked; loading; error.
- **Leads to:** Run.

### Disk › Settings

[devices 0001](../devices/decisions/0001-adding-and-recognising-disks.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md).

- **Purpose:** the disk's label and its sleep setting.
- **Shows:** Label; **Sleep when the queue is empty** (`Switch`); read-only identity (fingerprint,
  port, pool, GUID); **Retention**, read-only: the disk's policy ("7 days, 4 weeks, 6 months,
  0 years") and how many datasets have their own, with **Edit in Snapshots** linking to Disk ›
  Snapshots ([snapshots 0005](../snapshots/decisions/0005-snapshots-per-dataset.md)).
- **Actions:** Save changes.
- **States:** default; label missing; saving; saved; loading; error.

v1 has no way to remove a disk: the devices docs don't define one.

## Sync jobs

`/jobs`. [sync 0001](../sync/decisions/0001-sync-job-and-terms.md),
[sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md).

- **Purpose:** every sync job.
- **Shows:** the [schedule timeline](#schedule-timeline) for every disk, Week by default, above a
  table of Job (name and share), Disk, Folder, Schedule, Last run (with the New badge of a notice),
  Next run and Status (Enabled or Disabled).
- **Actions:** New sync job; per row, Run now and a menu with Dry run, Edit, Disable or Enable, and
  Delete. Delete asks first and says it goes to the audit log; it is disabled while the job has a
  queued or running run.
- **States:** default; empty (New sync job, and no timeline); loading; error.
- **Leads to:** Job, Create sync job, Edit sync job, Run.

### Schedule timeline

A card titled Schedule on [Sync jobs](#sync-jobs), the [Overview](#overview) and
[Disk › Sync jobs](#disk--sync-jobs), fed by `GET /api/schedules/timeline`
([spec](../sync/spec.md)). Design: [schedule-timeline-overview-audit.html](schedule-timeline-overview-audit.html).

- **Shows:** one lane per disk, in the Disks list's order, on a horizontal time axis in the host's
  time zone ("Times in {zone}"). Day is 12 hours back to 12 hours ahead, with hour ticks; Week is 1
  day back to 6 days ahead, with day ticks. A now line moves with the clock, and the past side is
  shaded.
  - each scheduled run from now on is a dashed block in its disk's chart colour, as long as the
    job's last finished run; a job that never ran gets a thin marker. Scheduled times already past
    are not drawn: the past shows what really ran;
  - each run that overlaps the window is a solid block from its start to its end (or to now while
    running), toned like its Status badge: succeeded, succeeded with a warning or skipped, failed,
    running (striped), cancelled. Queued runs are in Running now instead;
  - blocks that overlap in a lane stack into extra rows; a block wide enough shows its job name;
  - a legend under the chart.
- **Actions:** the Day / Week switch; hovering or focusing a block shows the job, its time and the
  schedule (or, for a run, its outcome and how long it took); clicking opens the Job or the Run.
- **States:** default; loading; error with Try again inside the card; empty ("No scheduled runs in
  this window", with a link to Sync jobs on the Overview). It is asked for again when a run ends, a
  job changes and every minute. On a narrow screen the chart scrolls sideways with the lane labels
  pinned.

## Create sync job and Edit sync job

`/jobs/new`, `/jobs/:jobId/edit`. [sync 0001](../sync/decisions/0001-sync-job-and-terms.md),
[sync 0002](../sync/decisions/0002-schedules.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md),
[platform 0002](../platform/decisions/0002-secrets-and-audit-log.md).

- **Purpose:** set up what a job copies, where to and when.
- **Shows:**
  - **Share:** Name, Share address (`//host/share`), Subfolder, Username, Password. On edit, an empty
    password keeps the saved one.
  - **Destination:** Disk and Folder in the pool.
  - **Schedule:** None, Daily, Weekly (weekday tags) or Monthly (a day of the month), and a time,
    with a note that times are the host's time zone.
  - **Mirror** (`Switch`), with what it deletes and its guard as sync 0004 states them; **Exclude
    patterns**; **Enabled**.
- **Actions:** Create sync job or Save changes; Cancel.
- **States:** default; validation error (each field's error under it); editing while a run is in
  progress (an info alert: the run keeps the settings it started with, and changes apply from the
  next run).
- **Leads to:** Job.

## Job

`/jobs/:jobId`. [sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md),
[sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md).

- **Purpose:** one sync job: its latest outcome, its runs and its settings.
- **Shows:** the alert of an unseen [notice](#notices) (with Mark seen); the run in progress; the run
  history table; the job's settings as details.
- **Actions:**
  - **Run now** opens a dialog with **Dry run** and **Keep the disk awake** ticks. When the disk is
    asleep it says the disk wakes first. When the job is already queued or running, the dialog
    refuses and offers Open run.
  - Edit; a menu with Dry run, Disable or Enable, and Delete (as on [Sync jobs](#sync-jobs)).
- **States:** default; running; disabled; loading; error.
- **Leads to:** Run, Edit sync job, Disk.

## Run history

`/runs`. [sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[sync 0006](../sync/decisions/0006-run-history-and-logs.md).

- **Purpose:** every run of every job.
- **Shows:** filter tags with counts (All, Running or queued, Failed, Skipped, Dry runs); a table of
  Run, Status (with Dry run and New badges), Job (with its disk below), Trigger, Queued, Started,
  Duration, Copied, Deleted and Notice (the error or warning).
- **Actions:** Mark all seen; filter; open a run or a job; Previous and Next pages.
- **States:** default; empty; loading; error.
- **Leads to:** Run, Job.

## Run

`/runs/:runId`. [platform 0011](../platform/decisions/0011-live-run-progress.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md) to
[0006](../sync/decisions/0006-run-history-and-logs.md),
[snapshots 0004](../snapshots/decisions/0004-scope-versions-and-failures.md).

- **Purpose:** one run: its steps, live progress, its outcome and its log.
- **Shows:**
  - a summary (job, disk, trigger, queued, started, ended, duration, files copied, data copied,
    files deleted, snapshot). The snapshot is `dataset@name`, with "and the datasets below it", and
    links to Disk › Snapshots in that dataset's scope;
  - the steps as a `Timeline`, oldest first: Queued, Waking disk, Mounting share, Copying,
    Snapshot, Pruning;
  - **while running:** an indeterminate progress bar with files and data copied so far, files
    deleted, speed, elapsed time and the current file. There is no percentage or time left, as the
    total isn't known until rsync ends;
  - **when it failed:** a danger alert with the error and what to do, such as a link to the disk to
    Import anyway when its pool is in use by another system. A run cut off by a restart fails as
    interrupted. A skipped run or a warning (a failed snapshot or prune) shows a warning alert. A
    cancelled run says the files copied so far stay, and the next run continues them;
  - **a dry run:** what would be copied and deleted, and no snapshot;
  - **Log:** mono lines on a sunken panel, error lines in danger colour, a Live badge while running,
    and an **Errors only** filter.
- **Actions:** Cancel run (confirm dialog) while queued or running; Mark seen on a notice; Run again
  after a failed, skipped or cancelled run, and Run now after a dry run; open the job or the disk.
- **States:** by the run's status (queued, running, succeeded, failed, cancelled, skipped), with a
  warning or as a dry run, and: interrupted; log trimmed (over the cap; error lines kept); log
  expired (the summary stays); loading; error.
- **Leads to:** Job, Disk.

## Audit log

`/audit`. [platform 0002](../platform/decisions/0002-secrets-and-audit-log.md),
[devices 0003](../devices/decisions/0003-pool-import.md),
[snapshots 0003](../snapshots/decisions/0003-protection-and-removal.md).

- **Purpose:** the append-only record of destructive actions.
- **Shows:** a table of When (UTC), Who (always the admin account), What, Disk, Result and Detail; a
  disk filter; Previous and Next pages. The entries are snapshot removals, prunes, protects and
  unprotects, Import anyway, Delete sync job, and the files a mirror run deleted. A snapshot entry's
  Detail names each `dataset@name` and its result, and marks Other snapshots "not made by NotLost".
  Detail shows one line, cut off with an ellipsis, and a Show details button; an empty Detail shows
  an em dash and no button.
- **Actions:** Show details opens the whole entry in a dialog titled with its What: When (UTC), Who,
  What, Disk, Result and the full Detail with its line breaks kept. Closing it returns focus to the
  button.
- **States:** default; empty; loading; error.

## Questions this map answers

These were left to the screen design by the domain READMEs:

- **How a run's live progress and failures are shown:** see [Run](#run), [Overview](#overview) and
  [Run history](#run-history).
- **Whether a disk can be woken and put to sleep by hand:** yes, on [Disk › Overview](#disk--overview).
- **What each snapshot shows, and how Used is shown:** see [Disk › Snapshots](#disk--snapshots).
- **What the file browser looks like, and how to switch between live and a snapshot:** the View menu
  on [Disk › Files](#disk--files), and Browse on Disk › Snapshots.
- **How the whole disk and one dataset are told apart:** the Scope picker on
  [Disk › Snapshots](#disk--snapshots) and [Disk › Files](#disk--files), kept in the address.
