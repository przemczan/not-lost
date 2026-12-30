# v1 screens

The screens of NotLost v1, what each shows, its actions, its states and where it leads. It is the
screen map the approved prototype was built from; web implementation Tasks cite its sections.
Behaviour comes from the domain docs it links; this doc says only how the screens show it.

All screens use `@notlost/design-system` ([design-system.md](design-system.md)) and nothing else.
Every term on screen comes from the domain specs and glossaries. Where a screen needs something the
design system doesn't have, the section names the gap and what stands in for it; the gaps are
collected under [Design-system gaps](#design-system-gaps).

## Frame and navigation

Every screen but Sign in sits in the admin `AppShell`:

- **Sidebar:** Overview, Disks, Sync jobs, Run history, Audit log. Run history carries the count of
  unseen notices. Pools have no sidebar entry of their own: they are reached from their Disks, and
  **Disks** stays selected on every Disk, Pool and Prepare a disk screen.
- **Top bar:** breadcrumbs, the theme switch, and the account menu with Sign out, which leads to
  Sign in. A Disk reads "Disks › Backup A". A Pool reads "Disks › Backup A › `media`" when it sits
  on one Disk, and "Disks › `mirror-pool`" for a Mirror, whose two Disks are named in its header.
- **Page:** `PageHeader` (title, state badge, description, one primary action, tabs), then cards.
  Detail pages use a 2:1 grid with the details column on the right.

```text
Sign in ──► Overview
Overview ──► Disk, Pool, Run, Job, Add disk
Disks ──► Add disk (dialog) ──► Disk
      ├─► Prepare a disk ──► Disk
      ├─► Disk, Pool (each Pool in the row)
      └─► Pool › Files, Pool › Snapshots, Disk › Settings (row menu)
Disk: Overview │ Settings   (link tabs)
  Overview ──► Pool (Partitions and pools card), Add a pool, Run (queue, recent runs)
  Settings ──► Remove disk (confirmation dialog), Pool › Sync jobs (has-jobs)
Pool: Overview │ Datasets │ Zvols │ Sync jobs │ Snapshots │ Files │ Settings   (link tabs)
  Overview ──► Disk, Run, Add a mirror disk, Replace a mirror disk
  Datasets, Zvols ──► Properties (drawer), the typed confirmation dialog
  Sync jobs ──► Job, Create sync job
  Snapshots ──► Files in that snapshot, in the same scope (Browse)
  Files ──► Run (while a run is in progress)
  Settings ──► Destroy pool (typed confirmation dialog)
Sync jobs ──► Job ──► Edit sync job, Run
          └─► Create sync job
Run history ──► Run ──► Job, Pool (when a pool problem caused the failure), Disk (a disk problem)
Audit log
```

Mock: [storage-management.html](storage-management.html).

### Old addresses

The Disk's tabs for jobs, snapshots and files move to its Pool
([devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md)). Old links keep working:

| Old address                                         | Leads to                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------- |
| `/disks/:diskId`                                    | the [Disk](#disk) page, unchanged                                            |
| `/disks/:diskId/settings`                           | [Disk › Settings](#disk--settings)                                           |
| `/disks/:diskId/jobs`                               | the Disk's Pool's [Sync jobs](#pool--sync-jobs) when the Disk holds one Pool |
| `/disks/:diskId/snapshots?dataset=`                 | its Pool's [Snapshots](#pool--snapshots), keeping `dataset`, likewise        |
| `/disks/:diskId/files?dataset=&snapshot=&path=`     | its Pool's [Files](#pool--files), keeping the query, likewise                |
| any of the last three, Disk with two or more Pools  | the Disk page, where its Pools are listed                                    |

The redirect is a replace, so Back doesn't land on the old address again.

### A Disk with one Whole-disk Pool

Every stored disk becomes a Disk with one Whole-disk Pool, and it should read as it does today:

- **Disks** shows it on one row, with its Pool's name in the Pool column, as today.
- **Disk › Overview** keeps Power, Queue, Recent runs, Space and health and Details. The Space is
  its Pool's. The Partitions and pools card is one line: "Whole disk · `external-backup` · Single",
  with **Open pool**.
- The row menu's **Browse files** and **View snapshots** open the Pool's tabs, as they opened the
  Disk's before; old addresses lead there too ([Old addresses](#old-addresses)).
- The Pool's header names its Disk ("Single · Whole disk on External backup"), so the step from the
  Disk to its Pool is plain.

### Notices

A run that failed, was skipped, or succeeded with a warning is a **notice** until it is marked seen
([sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[snapshots 0004](../snapshots/decisions/0004-scope-versions-and-failures.md)). Notices show as alerts
on the Overview and the Job, as a **New** badge beside the run's status in Disks, Disk › Overview,
Pool › Overview, Sync jobs and Run history, and as the count on Run history in the sidebar.

### Problems

A Disk's problems are about power and identity (`not-ready`, `which-disk`, `not-found`,
`may-be-spinning`, `helper-unavailable`, `failed`); a Pool's are about the pool (`pool-degraded`,
`pool-incomplete`, `stale-mirror-disk`, `unknown-member`, `unsupported-layout`,
`pool-in-use-elsewhere`, `export-failed`, `locked`, `failed`)
([devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md#what-moves-where)). Each
shows where it belongs: a Disk's on the Disk page and the Disk's row; a Pool's on the Pool page, in
the Pool's line on its Disks' rows and pages, and on the Overview. `pool-degraded` also shows on
both of the Pool's Disks, since it is about one of them. A Pool problem's badge reads Degraded,
Incomplete, Stale disk, Unknown disk, Unsupported layout, In use elsewhere, Export failed, Locked or
Failed. The wording of each Pool problem is in
[Pool › Overview](#pool--overview).

### States shared by every screen

- **Loading:** the page header stays, and a card shows a spinning `loader-circle` icon with one line
  saying what is loading ("Loading disks…"). The design system has no Skeleton yet.
- **Error:** the page header stays, and a danger `Alert` says what failed and why, with a
  **Try again** button that reloads the screen.
- **Empty:** an `EmptyState` says why the list is empty and offers the action that fills it.
- **Pool not imported:** a screen that needs the Pool imported (Datasets, Zvols, Files, a dataset's
  snapshots) says so and offers **Wake pool**. Opening a screen never wakes a Pool or a Disk
  ([browse 0002](../browse/decisions/0002-waking-leases-and-open-streams.md),
  [devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md)).

Times are the host's time zone in lists and details, and UTC in the audit log. A missing value is an
em dash. Sizes are decimal (GB, TB), as disk makers print them.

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
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md),
[platform 0011](../platform/decisions/0011-live-run-progress.md).

- **Purpose:** what needs attention now, and every disk at a glance.
- **Shows:** the notices and Pool problems across the top, then a 2:1 grid: Running now and
  Schedule on the left, Next scheduled runs and the disks on the right. On a narrow screen the
  columns stack.
  - one alert per [notice](#notices): danger for a failed run, warning for a skipped run or a
    warning. It shows the newest 50 (`GET /api/runs?filter=notices`); past them, a line says how
    many more there are, with a link to Run history;
  - one warning alert per degraded or incomplete Pool, in the words of
    [Pool › Overview](#pool--overview), with **Open pool**. They stay until the Pool is whole again
    and can't be marked seen;
  - **Running now:** one block per Pool with a queued or running run, titled with the Pool and its
    Disks ("`external-backup` on External backup"): the run in progress with the same live progress
    as [Run](#run), fed by the runs stream, and under it "Next in queue", that Pool's queued runs in
    the order they run. A Pool that is resilvering or scrubbing shows its progress here too;
  - **Schedule:** the [schedule timeline](#schedule-timeline) for every Pool, Day by default.
    Empty, it links to Sync jobs;
  - **Next scheduled runs:** the next 5, with job, Pool and time in the host's time zone. A time
    that has passed drops off at once; the list is asked for again when a run ends, a job changes
    and every minute. Empty, it says "No scheduled runs" with a link to Sync jobs;
  - under it, the Disks as one column of cards: each with its state badge, then one line per Pool
    on it (name, Partition or Whole disk, state or problem badge, space as a `QuotaMeter`, or an em
    dash when the Pool was never read), queue, last run and next run, from the same sources as the
    Disks table. A Mirror Pool shows on both of its Disks' cards. It shows what the server last saw
    and never wakes a disk. Beside the state badge, a **Health** icon toned by the Disk's last SMART
    read (Healthy, Check soon, Replace soon, Unknown, or a shield for Not read yet), with "Health:
    Healthy, read 2 h ago" as its tooltip; it opens the [health dialog](#disk-health-dialog). The
    card's list has a Health row with the same status as a badge.
- **Actions:** Add disk; Mark seen on each notice, and Run again on a failed or skipped one whose
  job still exists; open a run, a job, a Disk or a Pool. Run again starts the job with the run's own
  Dry run choice and without Keep awake; when the job is already queued or running, the notice
  offers Open run instead. A notice caused by a Pool problem links to the Pool to resolve it (such
  as Import anyway), and one caused by a Disk problem to the Disk.
- **States:** default; all quiet (no notices, nothing queued or running: a success alert naming the
  next scheduled run); no disks yet (Add disk, Prepare a disk, and a "Moving from nas-sync?" card
  with the `sudo notlost migrate-nas-sync <config.json>` command to copy); loading; error (Try again
  asks for everything again; when only the scheduled runs fail, their card shows the error with Try
  again and the rest of the page stays). While a stream is down, the page polls.
- **Leads to:** Run, Job, Disk, Pool, Add disk, Prepare a disk.

## Disks

`/disks`. [devices spec](../devices/spec.md),
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md); mock:
[storage-management.html](storage-management.html#f1).

- **Purpose:** every USB backup disk, and the Pools on each.
- **Shows:** a `DataTable`, one row per Disk, with the columns:
  - **Disk:** label, then model and size;
  - **State:** the power state (Asleep, Waking, Awake, Going to sleep) or, when the Disk has one,
    its own problem (such as Not ready);
  - **Pools:** one line per Pool on the Disk, in Partition order: its name as a link, then "Whole
    disk", "Partition 2" or "Mirror with Backup B", and its problem as a badge (such as Degraded or
    In use elsewhere). A Disk with one Pool has one line, as the Pool column had before;
  - **Space:** one `QuotaMeter` per Pool, on the same lines;
  - **Queue**, **Last run** (with the New badge of a notice) and **Next run**, across the Disk's
    Pools; with two or more Pools, the Pool is named under the run.

  Gap: `DataTable` has no grouped or nested rows, so the Pools are lines inside the cells, not
  rows of their own.

- **Actions:** **Add disk** (primary) and **Prepare a disk** in the header; open a Disk or a Pool;
  a row menu with, for a Disk with one Pool, Browse files, View snapshots and Settings as before;
  for a Disk with several, Open `<pool>` per Pool and Settings.
- **States:** default; no disks yet (an `EmptyState` with Add disk and Prepare a disk: "Add a disk
  that already has a ZFS pool, or prepare a new one"); loading; error.
- **Leads to:** Add disk, Prepare a disk, Disk, Pool and its tabs.

## Add disk

`/disks/new`, a dialog over Disks.
[devices 0001](../devices/decisions/0001-adding-and-recognising-disks.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md),
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md#adding-a-disk); mock:
[storage-management.html](storage-management.html#f21).

- **Purpose:** add a USB disk the server sees, with every Pool on it, so jobs can copy to them.
- **Shows:** the USB disks the host sees (model, serial, port, size); disks already added are shown
  disabled as "Added as Backup A". A Label field.
- **Actions:** Add disk, which wakes the disk once to read its Pools and fingerprint; Cancel.
- **States:**
  - pick a disk;
  - disk with no serial: an info alert that it is recognised by vendor, product and USB port and
    checked by a Pool's GUID, and that moving it to another port asks for a confirmation;
  - reading the disk: the steps (waking, waiting for the pools, finding the pools);
  - pools found: every Pool on the disk, before the user confirms, each with its name, Layout and
    "Whole disk" or its Partition. A Mirror Pool whose other side is on an added Disk says "Mirrored
    with Backup A"; one whose other side is on no added Disk says "Its other disk isn't added yet".
    Then **Add disk** again to confirm, and once added, Create sync job and Open disk;
  - refused, each with its reason: `no-pool` ("This disk has no ZFS pool"), with **Prepare this
    disk**, which opens [Prepare a disk](#prepare-a-disk) with it picked; `unsupported-layout`,
    naming the Pool and saying NotLost manages Single and two-way Mirror pools only;
    `already-added`; `pool-already-added`, naming the Disk that holds it;
  - no new disk found;
  - error.
- **Leads to:** Disk, Create sync job, Prepare a disk, or back to Disks.

## Prepare a disk

`/disks/prepare`, a page of its own; `?busId=` when a disk is picked.
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md),
[platform 0015](../platform/decisions/0015-file-system-port.md#diskpreparationport),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#a-disk-being-prepared),
[helper spec](../platform/helper-spec.md#new-operations); mock:
[storage-management.html](storage-management.html#f9).

- **Purpose:** turn a blank or used USB disk into a Disk with one or more Pools, in guided steps.
- **Shows:** a `PageHeader` ("Prepare a disk", with the picked disk's model and size as its
  description) and a 2:1 grid: the current step's card on the left, and on the right the steps as a
  `Timeline`: Pick a disk, Wipe, Partitions, Pools, Add disk. A done step is success-toned with what
  it did ("Wiped · 2 partitions and 1 pool removed"), the current one accent-toned, a failed one
  danger-toned, the rest neutral. Gap: the design system has no Stepper; `Timeline` stands in.
  Each step card has the step's **Back out** at its foot, saying what it leaves behind.
- **Steps:**
  1. **Pick a disk:** a `RadioGroup` of the USB disks that aren't added, each with its model, size,
     USB port and serial, and what is on it from `disk.readLayout` ("Empty", "2 partitions: ext4,
     ntfs", "1 ZFS pool: `old-backup`"). Disks that can't be picked are shown disabled with why:
     "Added as Backup A", "In use: mounted at `/media/usb`" (`target-in-use`), "Holds the system"
     (`target-system`). **Continue** goes to Wipe. Back out: **Cancel**, nothing has changed.
  2. **Wipe:** the disk's layout as read (partitions with their size and file system, Pools found),
     an info line that wiping removes the partition table and every signature, so the data can't be
     used, but isn't a secure erase, and **Wipe disk…**, which opens the
     [typed confirmation dialog](#typed-confirmation-dialog) for `disk.wipe`. While it runs: the
     helper's steps (clearing ZFS labels, removing signatures, clearing the partition table,
     checking it is empty) with an indeterminate `ProgressBar`. Failed: a danger alert with the
     host's message, and **Try again**, which asks for a fresh confirmation. Back out: **Cancel**;
     after a wipe it says the disk stays wiped and empty.
  3. **Partitions:** a `RadioGroup`: **Whole disk** (one Pool; NotLost writes no partition table,
     as `zpool create` makes its own) or **Several partitions**. Several shows a table of
     partitions, each with its number, a size (`Input` with a GB or TB `Select`) and a remove
     button, the last one "Rest of the disk", each number with its colour's swatch; **Add partition**
     up to 16; a `DiskLayoutBar`, **Disk layout**, drawing every partition with a valid size and
     the rest of the disk ("Partition 3 · rest of the disk", the disk's size less the fixed sizes),
     each in its own colour with its size. When the sizes reach the disk's size the rest isn't
     drawn and the danger `Alert` says nothing is left for it. Sizes are rounded
     down to whole MiB, as the hint says. Errors: a size of 0, the sizes over the disk's size. **Write partitions** runs
     `disk.writePartitionTable`, with the steps and a `ProgressBar`; Whole disk goes straight to
     Pools. Failed: the host's message and Try again. Back out: **Cancel**; the disk keeps the
     partition table, and the next Prepare wipes it again.
  4. **Pools:** one row per Partition (or one for the Whole disk): the Partition and size, a
     **Pool name** `Input`, and the Layout, Single, read-only. A name is checked as it is typed: ZFS
     name rules, and not the name of a Pool imported or importable on this host. A `Disclosure`
     "Pool defaults" says each Pool gets lz4 compression and access time off, and that they can be
     changed later in its root dataset's properties. **Create pools** runs `pool.create` for each in
     turn, each row showing Waiting, Creating, Created or Failed with the host's message; Try again
     retries the failed ones. While no pool is created, **Back** returns to Partitions: after Whole
     disk it only drops the choice, as nothing was written; after written partitions it goes
     through the typed wipe confirmation, since only a wipe takes the table away. Back out:
     **Cancel** removes the new Pools first, through the typed
     confirmation dialog for `pool.destroy` (its preview says they are empty), since a disk with
     imported Pools can't be wiped again.
  5. **Add disk:** a **Label** field and a summary of what is added: the disk, its Partitions and
     the Pools on them. **Add disk** adds it as [Add disk](#add-disk) does, without the wake, as the
     disk is already awake. Done: a success alert "Backup C is added with 2 pools", with **Create
     sync job** and **Open disk**. Refused: Add disk's reasons, with Try again. Back out: **Cancel**
     works as on Pools.
- **States, at any step after Wipe:**
  - **Start again:** the helper restarted, so it no longer knows the disk is being prepared. A
    warning alert says so. Before any Pool is created, **Start again** goes back to Wipe with the
    same disk, which "takes a moment, as the disk is nearly empty". Once Pools are created, the
    disk can't be wiped while they are imported (`target-in-use`), and they can't be destroyed
    until their Disk is added: the alert names them and offers **Go on to Add disk**, which adds
    the disk with the Pools it holds, and the step has no Cancel;
  - **Disk gone:** the disk is no longer listed by the host (unplugged). An alert says so, with
    **Pick another disk**;
  - leaving the page: a confirm dialog says the disk keeps what was done so far and isn't added.
    Coming back to `/disks/prepare?busId=` reads the disk again and goes on at the first step not
    done, or shows Start again;
  - loading; error.
- **Reached from:** Disks (**Prepare a disk**), the Disks empty state, the Overview's no disks yet
  state and Add disk's `no-pool` refusal (**Prepare this disk**).
- **Leads to:** Disk, Create sync job, or back to Disks.

Creating a Mirror isn't part of Prepare: a Mirror is made from a Single Pool with
[Add a mirror disk](#add-a-mirror-disk-and-replace-a-mirror-disk).

## Disk

`/disks/:diskId` and its link tabs: Overview, Settings. The header shows the Disk's label, its state
badge, and its model and size. Its Pools have their own page, [Pool](#pool).

### Disk › Overview

[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md),
[devices 0004](../devices/decisions/0004-operation-queue-and-leases.md),
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md),
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md); mock:
[storage-management.html](storage-management.html#f2).

- **Purpose:** the Disk's power, what keeps it awake, the Pools on it, its queue and its identity.
  Wake and sleep by hand.
- **Shows:**
  - **Power** card: the state, and **What keeps it awake**: each leased Pool on it with its lease
    (a run, a browse session, a wake by hand, a resilver or a scrub), each with until when;
  - **Partitions and pools:** while the layout is read, a `DiskLayoutBar` of the Disk's partitions,
    each with its Pool (or "No pool") in the legend, and free space; under it a `DataTable` of
    Partition ("Partition 1", or "Whole disk", with its colour's swatch), Size,
    Pool (its name as a link, or "No pool"), Layout (Single, or "Mirror with Backup B"), State
    (Not imported, Imported, Degraded, or the Pool's problem) and Space (`QuotaMeter`). Partitions
    are read from the host while the Disk is awake; asleep, the card shows the Pools from what is
    stored, with their Partition, and says the sizes are read when it wakes; when an awake Disk's
    partitions couldn't be read, it says so with the helper's reason when one is known. A Disk with one
    Whole-disk Pool has one row and **Open pool**. **Add a pool** sits at the card's head, and opens
    [Add a pool](#add-a-pool);
  - **Queue:** the runs in progress and queued on each of its Pools, in order, with the Pool named
    when the Disk holds more than one;
  - **Recent runs,** with the New badge of a notice, likewise;
  - **Health:** the Disk's health: its status icon and label, when it was read, the server's
    reasons when it isn't Healthy, and in short its temperature, how long it has been powered on
    and its bad sectors (reallocated, pending and uncorrectable together; life used for an NVMe
    disk). **Show SMART details** opens the [health dialog](#disk-health-dialog). It shows the last
    read while the Disk sleeps, and says so; never read, it says the health is read when the Disk
    next wakes. For a Disk with one Pool, the card is "Space and health" and shows its Pool's space
    first, as before;
  - **Details:** fingerprint (vendor:product:serial), USB port, model, size, sleep settings, last
    woken.
- **Actions:**
  - **Wake disk** wakes each of its Pools that can be woken, and keeps them awake like a browse
    session ([devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md)).
  - **Sleep disk** exports each of its Pools and sleeps the Disk. It is disabled with its reason
    while any of them has a run queued or running. While a browse session is open on one, it asks
    "End browsing and sleep?" first; while one is scrubbing, "Stop the scrub and sleep?".
  - **Cancel run** on a queued run, after a confirm dialog.
  - **Add a pool**, on the Partitions and pools card. Once the layout is read, it is disabled with
    its reason under the card when the Disk offers no space: "Add a pool needs a GPT partition
    table, and this disk has an MBR table or none." (`wrong-table`), "A pool uses the whole disk, so
    there is no room for another." (`whole-disk-pool`), "No free space or empty partition is left on
    this disk." (`no-space`). Asleep, it is offered, as the page reads the Disk itself.
  - Open a Pool.
- **States:** awake with a run in progress; awake, browsing; asleep; waking (an indeterminate bar,
  the time so far against the wait limit, and the steps: power on per Disk, then waiting for and
  importing each Pool); going to sleep (export each Pool, unmount, power down); not ready; not found
  (unplugged); which disk (two disks with no serial: pick one by port); a Pool problem on one of its
  Pools (a warning alert naming the Pool, with Open pool; the problem itself is resolved on the
  Pool); loading; error.
- **Leads to:** Pool, Run, Add a pool.

#### Add a pool

`/disks/:diskId/add-pool`, a page laid out like [Prepare a disk](#prepare-a-disk); `?additionId=`
once the Add has started. [platform 0017](../platform/decisions/0017-adding-a-pool-to-an-added-disk.md),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations).

- **Purpose:** a new Single Pool on a Disk that is already added: in the free space of its GPT, on an
  empty Partition, or on a Partition left by a destroyed pool. One Pool per Add.
- **Header:** the breadcrumbs "Disks › Backup A › Add a pool"; the title "Add a pool", with the
  Disk's label and size as its description. On entry the page reads the Disk's spaces, which wakes
  its power only; its Pools aren't imported for it.
- **Steps:** a `Timeline` of Space, Pool and Create, toned as Prepare's. Each card's Back out says
  nothing has changed on the disk, with **Cancel** back to Disk › Overview.
  1. **Space:** a `DiskLayoutBar` of the Disk's Partitions and free space, then a `RadioGroup`, by
     start: **Free space** with its size; **Partition 2**, "400 GB · Empty"; **Partition 3**, "600 GB
     · Destroyed pool `old-backup`: its label is cleared first". Partitions that can't be used are
     disabled with why: "Holds a file system: ext4" (`file-system`), "Holds the pool `tank`"
     (`pool-label`, the Disk's own Pools included), "Holds the destroyed pool `old`, which this host
     still knows" (`known-pool`), "Holds data NotLost doesn't recognise: crypto_LUKS"
     (`unknown-signature`). Free space asks its size: **Rest of the free space** (the default, with
     its size) or **A size**, in GB or TB, rounded down to whole MiB; errors: "A pool needs at least
     64 MiB.", "Larger than the free space (500 GB). To use all of it, choose Rest of the free
     space.". When the Disk offers nothing, or a Pool on it is in use,
     a warning alert says why (as `blocked` names it: not plugged in, no GPT, a Whole-disk Pool, no
     space, a run, browsing, a scrub, a resilver, open read-only, or another flow on the Disk), with
     **Check again** for the ones that pass (a failed check says so in the alert), and nothing is
     offered.
  2. **Pool:** the **Pool name** `Input`, checked as it is typed as Prepare checks names, and the
     "Pool defaults" `Disclosure` (Single, ashift 12, lz4, access time off). **Back** and
     **Continue**.
  3. **Create:** the Disk, the space, the Pool's name and Single, then an info alert: the Disk's other
     Pools (`tank`, `media`) are exported while the pool is added, and imported again afterwards,
     even if adding fails; runs on the Disk wait. **Add pool** starts it. On a destroyed pool's
     Partition the button is **Add pool…**, danger-toned, and opens the
     [typed confirmation dialog](#typed-confirmation-dialog) for `partition.clearDestroyedPool`
     first; the Add starts with the confirmation. A refusal (a name taken on the host, a Pool now in
     use) shows the server's message on the card; one inside the dialog closes it, unless the
     confirmation is to be asked for again.
- **While it runs:** a `StepList` of the host's steps, only those this Add takes: exporting the
  Disk's other Pools (named), writing the Partition or clearing the destroyed pool's label, creating
  the Pool, importing the other Pools again. The page polls the Add; leaving doesn't stop it.
- **Done:** a success alert "`media` is added to Backup A.", each exported Pool "imported again",
  with **Create sync job** and **Open pool**.
- **Failed:** a danger alert with the host's message, each exported Pool imported again or "not
  imported again" with the host's message (that Pool then shows the `failed` problem), and **Try
  again**, which reads the Disk's spaces again and goes back to Space, keeping the name. Back out:
  that the other Pools are imported again, or naming those that aren't, and **Cancel**.
- **States:** loading ("Reading the disk…"); error; resumed from `?additionId=`, which shows the
  Add as stored, without reading the Disk's spaces again; an `additionId` not stored offers
  **Open disk** and **Start again**.
- **Leads to:** Pool, Create sync job, Disk.

#### Disk health dialog

[Devices 0005](../devices/decisions/0005-disk-health.md) (SMART health). "Disk health (SMART)", opened from the
Overview card's Health icon and the Disk page's Show SMART details.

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

### Disk › Settings

[devices 0001](../devices/decisions/0001-adding-and-recognising-disks.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md),
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md#what-moves-where).

- **Purpose:** the Disk's label and its power settings.
- **Shows:** Label; **Sleep when the queue is empty** and **Spin the disk down when it sleeps**
  (`Switch`); read-only identity (fingerprint, port, model). Retention moved to the
  [Pool](#pool--settings).
- **Actions:** Save changes.
- **States:** default; label missing; saving; saved; loading; error.

[devices 0013](../devices/decisions/0013-removing-a-disk.md) adds a **Remove disk** card with a
danger border below the settings, like Destroy pool:

- **Shows:** what it does: the Pools only on this Disk leave NotLost and stay on the disk,
  exported; a Mirror whose other side is on another Disk is kept, degraded; and **Remove disk…**.
- **Actions:** Remove disk… opens a confirmation `Dialog` with `tone="danger"`, not a typed phrase:
  nothing on the disk is destroyed. It lists **Pools removed from NotLost** and **Mirrors kept,
  degraded**, and says "The removed pools' retention (snapshot settings) goes with them; their data
  stays on the disk." **Cancel** and a danger **Remove disk**. A failed remove shows the error in the dialog.
  Remove disk… is disabled with its reason, the first that holds:
  - `has-jobs`: "Delete or move the 2 sync jobs of Photos and Music first.", each Pool linking to
    its Pool › Sync jobs;
  - `run-active`: "A sync run is queued or running on a pool on this disk.";
  - `scrub-running`: "A scrub is checking a pool on this disk. Stop it first.";
  - `resilvering`: "A pool on this disk is copying data back onto a returned disk. Wait until it
    is done.";
  - `read-only`: "A pool on this disk is open read-only. Close it first.";
  - `last-good-side`: "This disk holds the only up-to-date side of a mirrored pool, so the pool
    would have no disk to wake from.";
  - `side-unknown`: "Wake Photos once first, so NotLost knows its side on this disk.";
  - `busy`: "A mirror disk is being added or replaced on a pool on this disk. Finish or leave it
    first."

  After the remove a `Toast` says the Disk is removed, and the page goes to Disks. A sleeping or
  unplugged Disk can be removed too.
- **States:** default; blocked (one of the reasons above); confirming; removing; failed; loading;
  error.

## Pool

`/pools/:poolId` and its link tabs: Overview, Datasets, Zvols, Sync jobs, Snapshots, Files,
Settings. [devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md),
[platform 0015](../platform/decisions/0015-file-system-port.md).

The header shows the Pool's name, its state badge (Not imported, Importing, Imported, Degraded,
Resilvering, Exporting, Read-only, or its problem) and its Layout with its Disks: "Single · Whole disk on
External backup", "Single · Partition 2 of Backup C", or "Mirror · Mirrored on Backup A and
Backup B", each Disk a link. The primary action is **Wake pool** when it isn't imported and **Sleep
pool** when it is; a `Menu` beside it holds **Export pool** and **Start scrub**. A Pool open
read-only ([devices 0012](../devices/decisions/0012-opening-a-stale-mirror-disk-read-only.md)) has
a "Read-only" badge; **Sleep pool** is the primary action, **Close (export)** is in the menu, and
**Start scrub** is hidden.

### Pool › Overview

[devices 0003](../devices/decisions/0003-pool-import.md),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md#a-mirror-pool-with-a-disk-missing),
[platform 0015](../platform/decisions/0015-file-system-port.md#filesystemport),
[helper spec](../platform/helper-spec.md#new-operations); mock:
[storage-management.html](storage-management.html#f4), the problems in
[frame 17](storage-management.html#f17).

- **Purpose:** the Pool's state, its disks, status and errors, scrub, queue and space. Wake, sleep,
  export and import by hand.
- **Shows:** the Pool's problem as an alert across the top, then a 2:1 grid:
  - **Status:** the Pool's state in ZFS's words as a badge (Online, Degraded, Faulted, Offline,
    Unavailable, Removed, Suspended), then **The pool's disks**, a `DataTable` of Disk (label as a
    link), Partition or Whole disk, State (Online, Missing since 3 Dec, Resilvering, Faulted…),
    Read, Write and Checksum errors, and a row action. Under it, the damaged files: "No damaged
    files", or a danger line "2 files are damaged" with the host's own message. The card's header
    holds **Add a mirror disk** for a Single Pool. While not imported the card lists the Pool's
    disks from what is stored, without errors, and says "Wake the pool to read its status";
  - **Scrub:** the last scrub ("Last scrub 3 Dec, 6 h 12 min: no errors, 0 B repaired") with
    **Start scrub**; while one runs, a `ProgressBar` with its percentage, when it started, the bytes
    repaired and errors so far, a note that the Pool stays awake until it ends, and **Stop scrub**.
    A resilver shows the same way, titled Resilvering, with no Stop. Not imported: "Wake the pool
    to see its last scrub";
  - **Queue** and **Recent runs** of this Pool, as on the Disk;
  - in the right column, **Space** (`QuotaMeter` of allocated against size, then used, available,
    and the counts of datasets, zvols and snapshots) and **Details** (name, GUID, Layout, created,
    retention, last imported, next run).
- **Actions:**
  - **Wake pool** imports the Pool, waking its Disks first when they sleep, and keeps it awake like
    a browse session. **Sleep pool** exports it and sleeps each of its Disks that no other leased
    Pool holds; it is disabled with its reason while a run is queued or running, and asks first
    while browsing or scrubbing.
  - **Export pool** (menu) exports it and leaves its Disks awake; they sleep as their own setting
    says. Disabled with its reason while a run is queued or running.
  - **Start scrub** and **Stop scrub**, with no confirmation: a scrub destroys nothing.
  - **Add a mirror disk** and **Replace**, see
    [Add a mirror disk and Replace a mirror disk](#add-a-mirror-disk-and-replace-a-mirror-disk).
  - **Open read-only…** and **Close and wake**, in the `stale-mirror-disk` alerts below.
  - **Cancel run** on a queued run, after a confirm dialog.
- **States:**
  - **imported**, **not imported** (Status and Scrub from what is stored), **importing** and
    **exporting** (the steps, as on the Disk), **scrub running**, **resilvering**;
  - **`pool-degraded`**, a warning: "Mirrored on Backup A and Backup B, but Backup B is missing.
    Your data has only one copy until it is back." Backup B's row is Missing, with **Replace**;
  - **`pool-incomplete`**, a warning: "Its other disk isn't added yet. Add it to use this pool."
    with **Add disk** and **Add a new mirror disk**. The header reads "Mirror · on Backup A", as the
    other side has no Disk. **Add a new mirror disk** opens a confirm dialog, "`<pool>`'s other disk
    is lost": anything newer on that disk is gone for good. Confirming turns the alert into
    `pool-degraded` (no host command runs), and **Replace** then fills the side. The disk that only
    has the out-of-date side is a separate case ("Open a stale mirror disk read-only");
  - **`stale-mirror-disk`**, a danger alert: "Backup B missed the changes made while it was away.
    Connect Backup A to wake this pool." Wake pool is disabled with that reason. When the Pool is
    not imported, Backup A's Disk isn't found and nothing else holds the Pool, the alert has
    **Open read-only…**, a confirm dialog: Backup B missed the changes since 3 Dec; nothing is
    written to it (no runs, snapshots or scrubs); close it before Backup A is connected; the open
    goes to the audit log ([devices 0012](../devices/decisions/0012-opening-a-stale-mirror-disk-read-only.md));
  - **open read-only**, an info alert: "Opened read-only: an older copy from Backup B. Runs wait
    until Backup A is back." The Pool is imported and `stale-mirror-disk` stays. When Backup A is
    found, the alert says it is connected, with **Close and wake**: it exports the Pool (asking
    first while someone is browsing) and wakes it whole, and ZFS resilvers Backup B. Nothing
    closes the Pool by itself. Write actions are disabled with "The pool is open read-only" (see
    the tabs below);
  - **`unknown-member`**, a danger alert: "This pool was changed outside NotLost: it has a disk
    NotLost doesn't know. NotLost won't import it." No action: it is put right from a shell;
  - **`unsupported-layout`**, a danger alert: "`<pool>` is a raidz pool. NotLost manages Single and
    two-way Mirror pools only, and won't import it." No action;
  - **`pool-in-use-elsewhere`**, a danger alert with **Import anyway**: a danger dialog that needs a
    "No other system is using this pool" tick, and says the action goes to the audit log;
  - **`export-failed`**, a warning: the host's message, that the Pool stays imported and its Disks
    awake, with **Try again**;
  - **`locked`**, an info alert: the Pool is encrypted, which v1 doesn't unlock;
  - **`failed`**: the operation and the host's message, with Try again;
  - loading; error.
- **Leads to:** Disk, Run, Add a mirror disk, Replace a mirror disk, Add disk.

#### Add a mirror disk and Replace a mirror disk

`/pools/:poolId/mirror/add` and `/pools/:poolId/mirror/replace?member=<vdev GUID>`, pages laid out
like [Prepare a disk](#prepare-a-disk).
[devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md#layouts-notlost-manages),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations);
mock: [storage-management.html](storage-management.html#f7).

- **Purpose:** make a Single Pool a Mirror on a second Disk, or give a Mirror a new disk in place of
  one that is missing or failing. The new disk is always used whole.
- **Where they start:** **Add a mirror disk** in the Status card of a Single Pool. **Replace** on a
  member row of The pool's disks, for a Mirror: the row's main action when the Disk is Missing or
  has errors, else in the row `Menu`. On a `pool-incomplete` Mirror, the alert offers **Add a new
  mirror disk**, which opens a confirm dialog "`<pool>`'s other disk is lost" (see Pool ›
  Overview). Both pages need the Pool imported; not imported, they are disabled with "Wake the pool
  first", and they are also refused while a run is active or a resilver runs. A `hand` lease is
  held while the page is open.
- **Header:** the breadcrumbs of the Pool, then the page. The title is "Add a mirror disk" or
  "Replace a mirror disk"; the description names the Pool and, once picked, the new disk: "To
  `external-backup` · Seagate Expansion 14TB · 14 TB", or "Backup B in `documents` · Samsung T7
  2TB · 2 TB" for a Replace.
- **Steps:** a `Timeline` of four steps, with no Partitions step:
  1. **Pick a disk:** as Prepare's, and disks smaller than the side that stays (`tooSmall`) are
     disabled with "Smaller than the pool (2 TB)".
  2. **Wipe:** as Prepare's.
  3. **Attach** (add) or **Replace** (replace): the Pool, the side that stays, on a Replace the
     side that leaves (its Disk and vdev GUID) and the new disk as a Whole disk. Attach runs
     `pool.attachMirrorDisk` with no further confirmation, as the disk was just wiped. **Replace**
     opens the [typed confirmation dialog](#typed-confirmation-dialog) for
     `pool.replaceMirrorDisk`: the phrase is the Pool's name, and the preview names the Pool, the
     side that leaves by its Disk and vdev GUID, and the new disk. A failing side stays a source
     until the resilver ends.
  4. **Add disk:** the Label of the new Disk, then Add disk, which links it to the Pool. Done: the
     Pool's Overview. The Pool holds the `upkeep` lease, so it stays awake until the copy ends.
- **States:** each step's progress and failure (the host's message, with Try again), as in
  Prepare; Start again after a helper restart; refused (the Pool isn't imported, a run is active, a
  resilver runs, or `target-in-use` or `target-system` on the new disk). After Attach or Replace the
  Pool's member rows read "Being replaced" (the side that leaves, until ZFS detaches it) and
  "Resilvering" (the new side), with the Status card's progress. When the resilver ends, the done
  alert names the Disk that left and says whether it is forgotten or kept: "Backup B is forgotten
  (it holds no other pool)", or "Backup B is kept (it holds `photos`)". Leaving before Add disk keeps
  the Pool working; its next wake shows `pool-incomplete` with **Add disk**.
- **Leads to:** Pool › Overview.

#### While a Pool is open read-only

Write actions on the Pool's tabs are disabled with the reason "The pool is open read-only"
([devices 0012](../devices/decisions/0012-opening-a-stale-mirror-disk-read-only.md)):

- Datasets and Zvols: New, Rename, Destroy and the other actions that change them. **Properties** still opens, to
  view the values: its controls and **Save changes** are disabled, with the reason in an info `Alert`;
- Snapshots: take, remove and protect; Browse stays;
- Sync jobs: **Run now**;
- Settings: **Destroy pool…**;
- Overview: **Add a mirror disk** and **Replace**; **Start scrub** is hidden.

Files, browsing, downloads and editing retention work as usual.

### Pool › Datasets

`/pools/:poolId/datasets`. [platform 0015](../platform/decisions/0015-file-system-port.md#properties),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md),
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md); mock:
[storage-management.html](storage-management.html#f14).

- **Purpose:** the Pool's Datasets: create, rename, destroy and set their properties.
- **Shows:** a `DataTable` in `zfs list` order, parents before children:
  - **Name:** the path below the Pool, indented one step per level, the last part in full weight;
    the root dataset shows the Pool's name and a "Root dataset" `Badge`. Gap: `DataTable` has no
    tree; the indent is in the cell's `render`, and the full name is the cell's `Tooltip`;
  - **Used**, **Available**, **Quota** (an em dash for none), **Mountpoint** (mono; "Not mounted"
    for `none`), and **Compression**;
  - a row `Menu`: Properties, New dataset inside, Rename, Destroy. The root dataset's menu has
    Properties and New dataset inside only.
- **Actions:**
  - **New dataset** (in the Datasets card's header, as the page header's primary action stays
    the Pool's): a `Dialog` with **Inside** (a `SelectMenu` of the Pool's Datasets,
    the row's when opened from a row) and **Name**, checked as typed (ZFS name rules, not taken).
    The full name shows under it. A `Disclosure` "Properties" holds compression, quota and
    mountpoint, each left as Inherit. Create.
  - **Rename:** a `Dialog` with **New name**, the full name below the Pool, so a Dataset can move
    inside its Pool; the hint says its Datasets, Zvols and snapshots move with it. When a sync job
    copies to a folder under it, a warning lists the jobs and says each keeps its folder, so its
    next run copies into a new folder at the old path. No typed confirmation: a rename destroys
    nothing.
  - **Destroy:** the [typed confirmation dialog](#typed-confirmation-dialog) for `dataset.destroy`:
    the phrase is the Dataset's full name; the preview lists every Dataset, Zvol and snapshot that
    goes, and the bytes freed. Sync jobs copying under it are listed in a warning in the dialog.
  - **Properties:** the [Properties drawer](#properties-drawer).
- **States:** default; only the root dataset (an `EmptyState`: "No datasets in `<pool>` yet", with
  New dataset); not imported ("Wake the pool to list its datasets", with **Wake pool**); creating
  and renaming (the dialog's button busy); failed (the host's message in the dialog); `Busy`, a run
  or browse session using the Pool ("A run is copying to this pool. Try again when it ends.");
  loading; error.
- **Leads to:** Properties, Pool › Snapshots (the Dataset's scope), Pool › Files (the Dataset's
  scope).

#### Properties drawer

A `Drawer` from the right, titled "Properties", with the full name below it, opened from a Dataset's
or a Zvol's row. [platform 0015](../platform/decisions/0015-file-system-port.md#properties),
[helper spec](../platform/helper-spec.md#mountpoints).

- **Shows:** one row per property, each with its control, its source and an **Inherit** button:
  - **Compression:** a `Select` of Off and the host's algorithms;
  - **Quota** and **Reservation** (Datasets only): a size `Input` with a GB or TB `Select`, and a
    **None** `Checkbox`;
  - **Mountpoint** (Datasets only): an `Input` (mono), and a **Not mounted** `Checkbox` for `none`.
    The hint says where it may be: below the Pool, `/mnt`, `/media` or `/srv`;
  - **Read-only** and **Access time** (Access time for Datasets only): a `Switch`.
  - **Source:** under each control, "Set here" (local), "Inherited from `external-backup`", or
    "Default". A changed value reads "Set here when saved". **Inherit** shows only when the value is
    set here, and makes the row read "Inherited from …" with the parent's value until saved.
- **Actions:** Save changes (sends only what changed, with `"inherit"` for an inherited row);
  Cancel. No confirmation: a property change destroys nothing. Setting Read-only on a Dataset a sync
  job copies to warns that its runs will fail.
- **States:** default; changed (Save enabled); saving; a property refused (its field error, the
  host's message); not imported (the drawer doesn't open; the row menu says "Wake the pool first");
  loading; error.

### Pool › Zvols

`/pools/:poolId/zvols`. [platform 0015](../platform/decisions/0015-file-system-port.md),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations);
mock: [storage-management.html](storage-management.html#f16).

- **Purpose:** the Pool's Zvols: create, resize, rename, destroy and set their properties.
- **Shows:** a `DataTable` of **Name** (the path below the Pool, as on Datasets), **Size**,
  **Used**, **Thin** (a "Thin" `Badge` for a sparse Zvol), **Compression** and **Read-only**, and a
  row `Menu`: Properties, Resize, Rename, Destroy.
- **Actions:**
  - **New zvol** (in the Zvols card's header): a `Dialog` with **Inside** (a Dataset), **Name**, **Size** (an `Input`
    with GB or TB, rounded down to whole MiB) and **Thin provisioned** (`Checkbox`: "Space is used
    only as data is written, so the pool can run out of space under it"). Create.
  - **Resize:** a `Dialog` with the size now and **New size**. Growing saves with **Resize**. A
    smaller size turns the dialog into a warning ("Shrinking loses the data past the new end.
    Whatever uses this zvol must be shrunk first.") and the button into **Shrink…**, which opens
    the [typed confirmation dialog](#typed-confirmation-dialog) for `zvol.resize`: the phrase is the
    Zvol's full name, the preview its size now and after.
  - **Rename:** as for Datasets.
  - **Destroy:** the typed confirmation dialog for `zvol.destroy`: the phrase is the full name, the
    preview its snapshots and the bytes freed.
  - **Properties:** the [Properties drawer](#properties-drawer), with Compression and Read-only.
- **States:** default; empty ("No zvols in `<pool>`", with New zvol); not imported (Wake pool);
  `target-in-use` on destroy or shrink ("`<zvol>` is in use: it has holders" with the host's
  detail); failed; loading; error.
- **Leads to:** Properties, Pool › Snapshots (the Zvol's scope).

### Pool › Sync jobs

`/pools/:poolId/jobs`. [sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md).

- **Purpose:** the jobs that copy to this Pool; they share its queue and run one at a time.
- **Shows:** the [schedule timeline](#schedule-timeline) for this Pool alone (one lane, with
  `LaneTimeline`'s `hideLaneLabels`), Week by default, then the same table as [Sync jobs](#sync-jobs), for this Pool only.
- **Actions:** New sync job (with this Pool filled in), and the row actions of Sync jobs.
- **States:** default; empty.
- **Leads to:** Job, Create sync job.

### Pool › Snapshots

[snapshots spec](../snapshots/spec.md), [snapshots 0001](../snapshots/decisions/0001-engine-creation-and-naming.md)
to [0006](../snapshots/decisions/0006-snapshots-on-a-pool.md),
[browse 0006](../browse/decisions/0006-dataset-scope.md); mock:
[per-dataset-snapshots.html](per-dataset-snapshots.html), drawn on a Disk before the Pool page;
read "Disk" there as "Pool".

`/pools/:poolId/snapshots?dataset=<full dataset name>`; without `dataset` it is the whole pool.

- **Purpose:** the Pool's snapshots, for the whole pool or one Dataset, and how many each Dataset
  keeps.
- **Shows:**
  - a toolbar above the card with the **Scope** `SelectMenu`: **Whole pool** first ("Every dataset,
    snapshots grouped by name"), then every Dataset and Zvol of the Pool in `zfs list` order.
    Each option's label is the path below the Pool (the Pool's name for the root dataset), and its
    second line is the snapshot count, the retention ("Own retention", "Retention from
    `backups`", "Pool retention") and the jobs it is the target of, or "Zvol" for a Zvol. While the
    Pool isn't imported the picker is disabled, with "Wake the pool to choose a dataset";
  - the **Snapshots** card. Its subtitle says the retention of the scope: "Pool retention: 7 days,
    4 weeks, 6 months · 2 datasets have their own" for the whole pool; "Keeps 7 days, 4 weeks,
    6 months, 2 years · own retention" or "… · from `backups`" or "… · pool retention" for a
    Dataset;
  - a table with a select column, Snapshot (label above the mono name), Kind (Automatic, Manual,
    Other), **Datasets** (whole pool only: how many Datasets hold the name, with a `Tooltip` listing
    them), Created, Used, Referenced and Status (Protected, **Partly protected** (whole pool only,
    "Protected on 2 of 4 datasets"), Being viewed, or "Another tag, can't release").
  - **Used** is shown as ZFS reports it, with a hint that it changes when neighbouring snapshots are
    removed. The removal dialog shows the real space freed, from the dry run.
  - Any snapshot that isn't held and isn't being viewed can be selected, Other ones included. In the
    whole pool a name is selectable only when none of its Datasets holds it or views it.
- **Actions:** each acts on the scope: every Dataset holding the name in the whole pool, the one
  Dataset otherwise. The dialogs say which, as "on 4 datasets" or "on `backups`".
  - **Take snapshot:** a dialog with a **Dataset** `SelectMenu` and an optional label; it needs the
    Pool imported. In a Dataset scope the Dataset is filled in; in the whole pool it starts empty
    and is required. The field's hint says the snapshot also covers the Datasets below it, by count.
    The whole pool has no snapshot of its own; picking the root dataset covers the Pool.
  - **Remove selected:** a danger dialog with the dry-run list, one row per `dataset@name`, and the
    space freed, confirmed with "Remove snapshots". When the selection holds Other snapshots, the
    dialog lists them under "Not made by NotLost" with a warning that another tool, such as sanoid,
    may rely on them, and "Remove snapshots" stays disabled until the **"Remove snapshots NotLost
    didn't make"** tick is set. Snapshot removal keeps this confirmation, not the typed one
    ([platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations)).
  - **Protect selected**, and **Protect** and **Unprotect** per row (Unprotect asks first). For an
    Other snapshot both ask first: "Protect `autosnap_…`?" says NotLost didn't make it and that the
    hold also stops the tool that made it from removing it, until it is unprotected.
  - **Edit retention:** in the whole pool, the Pool's policy; in a Dataset scope, that Dataset's.
    Four counts: days, weeks, months and years. A Dataset's dialog has a `RadioGroup`: **Use the
    parent's** (naming where it comes from and its counts, read-only) or **Its own** (the four
    inputs, starting from the inherited counts). The root dataset's dialog is the Pool's. The Pool's
    policy is stored by NotLost, so it can be edited while the Pool isn't imported; a Dataset's
    needs it imported. Lowering any count, or going back to a parent's with lower counts, lists the
    `dataset@name` the next prune would remove in this Dataset and the Datasets inheriting from it,
    with the space, and makes Save a danger button; while the Pool isn't imported the dialog says
    that list can't be shown.
  - **Browse:** opens Pool › Files in that snapshot, in the same scope: the whole pool for a
    whole-pool row, that Dataset for a Dataset row. Zvols have no Browse.
- **States:** default (whole pool); Dataset scope; Zvol scope (no Browse); not imported (Wake pool
  to list them; Edit retention still edits the Pool's); no snapshots ("No snapshots of `backups`
  yet", with Take snapshot); Dataset no longer in the Pool (an alert with **Show the whole pool**);
  take snapshot failed, removal failed and protect failed (ZFS's message per `dataset@name` on the
  row or in an alert, with Try again); loading; error.
- **Leads to:** Pool › Files.

### Pool › Files

[browse spec](../browse/spec.md), [browse 0001](../browse/decisions/0001-reading-files-through-the-helper.md)
to [0006](../browse/decisions/0006-dataset-scope.md),
[devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md).

`/pools/:poolId/files?dataset=&snapshot=&path=`; without `dataset` it is the whole pool.

- **Purpose:** browse the whole pool or one Dataset, live or inside one snapshot, and download
  single files.
- **Shows:**
  - a toolbar with the **Scope** `SelectMenu` (Whole pool, then the mounted Datasets by their
    path below the Pool, each with its snapshot count), the **View** menu (Live, or one snapshot by
    date, label and name: every name on the Pool for the whole pool, the Dataset's own for a
    Dataset) and breadcrumbs of the path from the scope's root (the Pool's name, or the Dataset's);
  - in a snapshot, a "Snapshot view" strip naming `dataset@name` in a Dataset scope, or the name in
    the whole pool, with **Back to live**;
  - the browse session alert: until when it keeps the Pool awake, with **End browsing**;
  - a table of Name, Type, Size and Modified, with a Download button per file, in pages. Datasets
    show as folders with a Dataset badge, and in the whole pool a **Browse dataset** button.
    Symbolic links show their target, special files and unreadable entries show a badge, and names
    that aren't UTF-8 are shown escaped. None of these can be downloaded; the disabled button says
    why.
- **Actions:** switch scope (opens its root, live); open a folder; Browse dataset; switch view;
  Download a file; End browsing.
- **States:** whole pool, live; whole pool, snapshot view; Dataset scope, live; Dataset scope,
  snapshot view; a Dataset that doesn't have that snapshot ("Not in this snapshot", an
  `EmptyState` listing the Datasets below it that do, each a button that opens it at its path,
  or "No dataset below it has this snapshot either"); Dataset no longer mounted (an alert with
  **Show the whole pool**); snapshots can't be opened because the Dataset's `snapdir` is disabled
  (the host's error, and Back to live); not imported (Wake pool to browse); waking; degraded (a
  warning strip: the Pool works from one Disk); run in progress (a notice that files may change
  while the run copies, with View run); session ended (the Pool's Disks then sleep as their sleep
  setting says); over the listing limit (the first entries, unsorted); empty folder; locked;
  loading; error.
- **Leads to:** Run.

### Pool › Settings

[snapshots 0006](../snapshots/decisions/0006-snapshots-on-a-pool.md),
[devices 0011](../devices/decisions/0011-destroying-a-pool.md),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations);
mock: [storage-management.html](storage-management.html#f22).

- **Purpose:** the Pool's identity, its retention, and destroying it.
- **Shows:** read-only identity (name, GUID, Layout, its Disks with their Partition or Whole disk);
  **Retention**, read-only: the Pool's policy ("7 days, 4 weeks, 6 months, 0 years") and how many
  Datasets have their own, with **Edit in Snapshots** linking to Pool › Snapshots; a **Destroy
  pool** card with a danger border at the foot: what it does (every Dataset, Zvol and snapshot in it
  goes), for each of its Disks that holds no other Pool "Backup C has no other pool, so NotLost
  forgets it. Prepare a disk can use it again.", and **Destroy pool…**.
- **Actions:** Destroy pool… opens the [typed confirmation dialog](#typed-confirmation-dialog) for
  `pool.destroy`: the phrase is the Pool's name; the preview its name, GUID, size and allocated, its
  Disks, and the counts of Datasets, Zvols and snapshots. It is disabled with its reason, the first
  that holds:
  - `asleep`: the Pool isn't imported. "Wake the pool to destroy it", with **Wake pool**. A
    `pool-incomplete` Pool is never imported, so it can't be destroyed;
  - `has-jobs`: "Delete or move its 2 sync jobs first", linking to Pool › Sync jobs;
  - `run-active`: the Pool has a queued or running run.

  After the destroy a `Toast` says the Pool is destroyed, and the page goes to the page of one of
  its Disks that is still added, or to Disks when every Disk was forgotten. A failed destroy shows
  the host's message, and the Pool keeps it as its `failed` problem.
- **States:** default; not imported (Destroy disabled, Wake pool); has sync jobs; run queued or
  running; destroying; failed; loading; error.

The root dataset can't be destroyed on Pool › Datasets: destroying it is destroying the Pool, here.

## Typed confirmation dialog

One `Dialog` with `tone="danger"` for every operation that needs a typed confirmation:
`disk.wipe`, `pool.destroy`, `dataset.destroy`, `zvol.destroy`, `zvol.resize` to a smaller size,
`pool.replaceMirrorDisk` and `partition.clearDestroyedPool`. [platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations),
[helper spec](../platform/helper-spec.md#typed-confirmations); mock:
[storage-management.html](storage-management.html#f18), the states in
[frame 19](storage-management.html#f19).

- **Purpose:** show exactly what goes, from the helper's own preview, and make the user type the
  target's name before it goes.
- **Shows:**
  - the title as a question naming the target: "Wipe WD Elements 25A3?", "Destroy pool
    `external-backup`?", "Destroy dataset `external-backup/pve`?", "Destroy zvol …?", "Shrink zvol
    …?", "Replace Backup B in `mirror-pool`?", "Clear the label of `old-backup`?";
  - one sentence on what happens and that it can't be undone. A wipe says the data is removed, not
    destroyed beyond recovery: it isn't a secure erase;
  - **What goes**, the helper's preview, as a compact `DataTable` or list with counts and sizes:
    - wipe: the disk (model, size, USB port, fingerprint), each Partition with its size and file
      system, and the Pools found on it by name;
    - pool destroy: its name, GUID, size and allocated, its Disks, and "3 datasets, 1 zvol,
      42 snapshots";
    - dataset and zvol destroy: every Dataset, Zvol and snapshot that goes, grouped by kind, the
      first 5 of each kind with "and 9 more snapshots", then the bytes freed;
    - zvol shrink: its size now and after, and the bytes lost past the new end;
    - mirror-disk replace: the Pool, the side that leaves (its Disk and vdev GUID) and the new disk;
    - destroyed pool's label clear: the Disk (name, USB port, fingerprint), the Partition (number,
      size, unique id) and the destroyed pool's name and GUID, as read from its label;
  - **Type `<phrase>` to confirm:** the phrase is the disk's name as Prepare shows it (its model,
    else its USB product name) for a wipe, the Pool's name for pool destroy and mirror-disk
    replace, the destroyed pool's name as its label holds it for a label clear, and the full name for a Dataset or Zvol. It shows in a mono `Badge`, with no Copy
    button so that it is typed, then an `Input` (mono, no autocomplete or spell check);
  - a footnote: "This confirmation expires at 14:35, 5 minutes after it was shown. The wipe is
    written to the audit log."
  - **Cancel** and the danger button named for the action (Wipe disk, Destroy pool, Destroy
    dataset, Destroy zvol, Shrink zvol, Replace disk, Clear label and add pool).
- **Behaviour:** the button stays disabled until the typed text, trimmed, equals the phrase exactly,
  case and all. The screen checks it only to enable the button; the helper decides. Paste is
  allowed. Enter submits once the button is enabled.
- **States:**
  - **loading the preview:** the body shows `loader-circle` and "Checking what would go…"; the
    field and button are disabled;
  - **ready:** as above;
  - **refused** before any preview, with the helper's reason: `target-in-use` ("This disk is in use:
    `sdb1` is mounted at `/media/usb`. Unmount it and try again.", or for a Dataset "… is mounted
    elsewhere" or for a Zvol "… has holders") and `target-system` ("This disk holds the system.
    NotLost never touches it."). Only **Close**;
  - **mismatch:** the helper refused the typed text (`confirmation-mismatch`): a field error "That
    doesn't match. Type `<phrase>` exactly.", and the dialog asks for a fresh preview, as each
    confirmation is used up by any request;
  - **expired:** the 5 minutes passed or it was used (`confirmation-expired`): the footnote turns
    into a warning "This confirmation expired.", the field is cleared and disabled, and **Show a
    fresh preview** asks again;
  - **stale:** what would go changed since the preview (`confirmation-stale`, such as a new snapshot
    or a disk swapped in the port): a warning "What would go has changed. Check the new preview and
    type the name again.", with the fresh preview shown and the field cleared;
  - **working:** the button busy ("Wiping…"), Cancel and closing disabled;
  - **failed:** a danger `Alert` with the host's message, saying the audit log has the entry, and
    **Try again**, which asks for a fresh preview;
  - **done:** the dialog closes and a `Toast` says what went ("`external-backup/pve` and 3 more
    destroyed, 412 GB freed").

Operations that destroy nothing use the normal confirm, or none: rename, property changes, scrub
start and stop, export, growing a zvol and creating a pool or partition table on a disk being
prepared. Snapshot removal keeps its own dialog, and Import anyway its tick.

## Sync jobs

`/jobs`. [sync 0001](../sync/decisions/0001-sync-job-and-terms.md),
[sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md),
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md).

- **Purpose:** every sync job.
- **Shows:** the [schedule timeline](#schedule-timeline) for every Pool, Week by default, above a
  table of Job (name and share), Pool (with its Disks below, such as "on Backup A"), Folder,
  Schedule, Last run (with the New badge of a notice), Next run and Status (Enabled or Disabled).
- **Actions:** New sync job; per row, Run now and a menu with Dry run, Edit, Disable or Enable, and
  Delete. Delete asks first and says it goes to the audit log; it is disabled while the job has a
  queued or running run.
- **States:** default; empty (New sync job, and no timeline); loading; error.
- **Leads to:** Job, Create sync job, Edit sync job, Run.

### Schedule timeline

A card titled Schedule on [Sync jobs](#sync-jobs), the [Overview](#overview) and
[Pool › Sync jobs](#pool--sync-jobs), fed by `GET /api/schedules/timeline`
([spec](../sync/spec.md), [sync 0008](../sync/decisions/0008-jobs-on-a-pool.md)). Design:
[schedule-timeline-overview-audit.html](schedule-timeline-overview-audit.html); lanes per Pool:
[storage-management.html](storage-management.html#f20).

- **Shows:** one lane **per Pool**, as runs queue and run per Pool: two Pools on one Disk may run at
  once, and a Mirror's runs belong to neither Disk alone. Lanes are in the Disks list's order, a
  Mirror Pool under its first Disk. Each lane's label is the Pool's name, with its Disks under it
  in small text ("on External backup", "on Backup A and Backup B"); the label links to the Pool.
  Gap: `LaneTimeline`'s lane label is one truncated line, so until it takes a second line the
  label is the Pool's name alone, with its Disks in the label's `Tooltip`. The
  timeline is on a horizontal time axis in the host's time zone ("Times in {zone}"). Day is 12
  hours back to 12 hours ahead, with hour ticks; Week is 1 day back to 6 days ahead, with day
  ticks. A now line moves with the clock, and the past side is shaded.
  - each scheduled run from now on is a dashed block in its Pool's chart colour, as long as the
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
[sync 0008](../sync/decisions/0008-jobs-on-a-pool.md),
[platform 0002](../platform/decisions/0002-secrets-and-audit-log.md).

- **Purpose:** set up what a job copies, where to and when.
- **Shows:**
  - **Share:** Name, Share address (`//host/share`), Subfolder, Username, Password. On edit, an empty
    password keeps the saved one.
  - **Destination:** **Pool**, a `SelectMenu` of the Pools NotLost knows, each as "`external-backup`"
    with "on External backup · Whole disk" as its second line, and **Folder** in the Pool, a path
    from its root dataset. A Pool with a problem shows it on its second line and can still be
    picked.
  - **Schedule:** None, Daily, Weekly (weekday tags) or Monthly (a day of the month), and a time,
    with a note that times are the host's time zone.
  - **Mirror** (`Switch`), with what it deletes and its guard as sync 0004 states them; **Automatic
    snapshots** (`Switch`, on for a new job), saying that snapshots already taken stay until removed
    and that other jobs copying into the same Dataset can still take their own
    ([snapshots 0007](../snapshots/decisions/0007-automatic-snapshots-per-job.md)); **Exclude
    patterns**; **Enabled**. This Mirror is the job option; the Pool Layout Mirror never shows on
    this form.
- **Actions:** Create sync job or Save changes; Cancel.
- **States:** default; validation error (each field's error under it, such as
  `destination-overlaps` on the Folder); editing while a run is in progress (an info alert: the run
  keeps the settings it started with, and changes apply from the next run).
- **Leads to:** Job.

## Job

`/jobs/:jobId`. [sync 0003](../sync/decisions/0003-runs-queue-and-overlap.md),
[sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md),
[sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md).

- **Purpose:** one sync job: its latest outcome, its runs and its settings.
- **Shows:** the alert of an unseen [notice](#notices) (with Mark seen); the run in progress; the run
  history table; the job's settings as details, Automatic snapshots (On or Off) among them, its Pool
  with its Disks.
- **Actions:**
  - **Run now** opens a dialog with **Dry run** and **Keep the disks awake** ticks. When the Pool
    isn't imported it says the Pool wakes first. When the job is already queued or running, the
    dialog refuses and offers Open run.
  - Edit; a menu with Dry run, Disable or Enable, and Delete (as on [Sync jobs](#sync-jobs)).
- **States:** default; running; disabled; loading; error.
- **Leads to:** Run, Edit sync job, Pool.

## Run history

`/runs`. [sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md),
[sync 0006](../sync/decisions/0006-run-history-and-logs.md).

- **Purpose:** every run of every job.
- **Shows:** filter tags with counts (All, Running or queued, Failed, Skipped, Dry runs); a table of
  Run, Status (with Dry run and New badges), Job (with its Pool and Disks below, as copied when it
  was queued), Trigger, Queued, Started, Duration, Copied, Deleted and Notice (the error or warning).
  A run whose Pool was destroyed keeps those names, as text
  ([devices 0011](../devices/decisions/0011-destroying-a-pool.md)).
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
  - a summary (job, Pool and its Disks, trigger, queued, started, ended, duration, files copied,
    data copied, files deleted, snapshot). The snapshot is `dataset@name`, with "and the datasets
    below it", and links to Pool › Snapshots in that Dataset's scope. When the Pool was destroyed,
    its name and Disks show as text, without a Pool link. When automatic snapshots were off for the
    job, it says so in place of the snapshot;
  - the steps as a `Timeline`, oldest first: Queued, Waking pool, Mounting share, Copying,
    Snapshot, Pruning; the last two are left out when the run takes no snapshot;
  - **while running:** an indeterminate progress bar with files and data copied so far, files
    deleted, speed, elapsed time and the current file. There is no percentage or time left, as the
    total isn't known until rsync ends;
  - **when it failed:** a danger alert with the error and what to do, such as a link to the Pool to
    Import anyway when it is in use by another system, or to add its other Disk when it is
    incomplete. A run cut off by a restart fails as interrupted. A skipped run or a warning (a
    failed snapshot or prune) shows a warning alert. A run on a degraded Pool succeeds as usual; the
    Pool's problem, not the run, carries the warning. A cancelled run says the files copied so far
    stay, and the next run continues them;
  - **a dry run:** what would be copied and deleted, and no snapshot;
  - **Log:** mono lines on a sunken panel, error lines in danger colour, a Live badge while running,
    and an **Errors only** filter.
- **Actions:** Cancel run (confirm dialog) while queued or running; Mark seen on a notice; Run again
  after a failed, skipped or cancelled run, and Run now after a dry run; open the job, the Pool or a
  Disk.
- **States:** by the run's status (queued, running, succeeded, failed, cancelled, skipped), with a
  warning or as a dry run, and: interrupted; log trimmed (over the cap; error lines kept); log
  expired (the summary stays); loading; error.
- **Leads to:** Job, Pool, Disk.

## Audit log

`/audit`. [platform 0002](../platform/decisions/0002-secrets-and-audit-log.md),
[platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md#audit-log),
[devices 0003](../devices/decisions/0003-pool-import.md),
[snapshots 0003](../snapshots/decisions/0003-protection-and-removal.md).

- **Purpose:** the append-only record of destructive actions.
- **Shows:** a table of When (UTC), Who (always the admin account), What, Target (the Disk, the
  Pool, or both as "`external-backup` on External backup"; for a disk being prepared, its model),
  Result and Detail; a Disk and Pool filter; Previous and Next pages. The entries are snapshot
  removals, prunes, protects and unprotects, Import anyway, Delete sync job, the files a mirror run
  deleted, and Wipe disk, Destroy pool, Destroy dataset, Destroy zvol, Shrink zvol, Replace
  mirror disk, Clear destroyed pool's label and Add a pool. A snapshot entry's Detail names each `dataset@name` and its result, and marks Other
  snapshots "not made by NotLost". A storage entry's Detail is the preview's summary ("3 datasets,
  1 zvol, 42 snapshots, 1.2 TB"), the identity that can't be looked up later (a GUID, a full name, a
  disk's fingerprint and bus id) and, on failure, the host's message. Detail shows one line, cut off
  with an ellipsis, and a Show details button; an empty Detail shows an em dash and no button.
  Entries from before the Pool page keep their Disk, as written.
- **Actions:** Show details opens the whole entry in a dialog titled with its What: When (UTC), Who,
  What, Target, Result and the full Detail with its line breaks kept. Closing it returns focus to
  the button.
- **States:** default; empty; loading; error.

## Design-system gaps

Each screen above uses only `@notlost/design-system` exports. Where one is missing, this stands in:

| Missing                                  | Where                                       | What stands in                                                         |
| ---------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| A Stepper                                | Prepare a disk, Add and Replace mirror disk | `Timeline`, one toned item per step, in the right column               |
| Grouped or nested `DataTable` rows       | Disks (the Pools of a Disk)                 | one line per Pool inside the Pools, Space and run cells                |
| A tree in `DataTable`                    | Datasets, Zvols                             | the Name cell's `render` indents by level; `Tooltip` has the full name |
| A size input with units                  | Partitions, Quota, Reservation, Zvol size   | `Input` (number) beside a GB or TB `Select`                            |
| A second line in a `LaneTimeline` label  | Schedule timeline (a Pool's Disks)          | the Pool's name alone; its Disks in a `Tooltip`                        |
| A countdown                              | Typed confirmation dialog                   | the expiry as a time in the footnote ("expires at 14:35")              |
| An icon for a Pool, a Dataset and a Zvol | nowhere yet                                 | Pools aren't in the sidebar; tables and menus need none                |

## Questions this map answers

These were left to the screen design by the domain READMEs and decisions:

- **How a run's live progress and failures are shown:** see [Run](#run), [Overview](#overview) and
  [Run history](#run-history).
- **Whether a disk can be woken and put to sleep by hand:** yes, on [Disk › Overview](#disk--overview),
  and a Pool on [Pool › Overview](#pool--overview).
- **What each snapshot shows, and how Used is shown:** see [Pool › Snapshots](#pool--snapshots).
- **What the file browser looks like, and how to switch between live and a snapshot:** the View menu
  on [Pool › Files](#pool--files), and Browse on Pool › Snapshots.
- **How the whole pool and one dataset are told apart:** the Scope picker on
  [Pool › Snapshots](#pool--snapshots) and [Pool › Files](#pool--files), kept in the address.
- **Where Disks and Pools sit, and where the old `/disks/:diskId/...` addresses lead:** see
  [Frame and navigation](#frame-and-navigation) and [Old addresses](#old-addresses).
- **How a Disk with one Whole-disk Pool is shown:** see
  [A Disk with one Whole-disk Pool](#a-disk-with-one-whole-disk-pool).
- **How wake and sleep steps show per Pool and per Disk**
  ([devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md)): power on and down
  per Disk, import, mount and export per Pool, on [Disk › Overview](#disk--overview) and
  [Pool › Overview](#pool--overview).
- **Whether timeline lanes are per Pool or per Disk** ([sync 0008](../sync/decisions/0008-jobs-on-a-pool.md)):
  per Pool, see [Schedule timeline](#schedule-timeline).
- **How a typed confirmation looks** ([platform 0016](../platform/decisions/0016-guards-for-destructive-operations.md)):
  see [Typed confirmation dialog](#typed-confirmation-dialog).
