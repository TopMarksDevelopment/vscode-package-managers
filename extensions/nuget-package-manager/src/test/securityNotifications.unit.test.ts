import assert from 'node:assert/strict';

import type {
  LocalFeedReminderCheck,
  SecurityAlertLevel,
  SecurityFindings,
  SecurityNotificationChoice,
  StartupSecurityCheck,
  UncheckedPackage,
} from '../extension/packages/securityNotifications';
import {
  announceNewVulnerabilities,
  findUncheckedPackages,
  findVulnerablePackages,
  LOCAL_FEED_REMINDER_KEY,
  remindAboutUncheckedPackages,
} from '../extension/packages/securityNotifications';
import type { InstalledPackage, PackageInstall, PackageVulnerability } from '../shared/model';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);

function install(
  project: string,
  version: string,
  vulnerabilities: readonly PackageVulnerability[] = [],
): PackageInstall {
  return {
    projectName: project,
    projectUri: `file:///${project}.csproj`,
    reference: { id: 'x', version, versionOrigin: 'project' },
    vulnerabilities,
  };
}

function installedPackage(
  id: string,
  installs: readonly PackageInstall[],
  extra: Partial<InstalledPackage> = {},
): InstalledPackage {
  return {
    consolidationNeeded: false,
    deprecated: false,
    id,
    installs,
    lookup: 'found',
    versions: [],
    ...extra,
  };
}

function memoryState() {
  const stored = new Map<string, unknown>();
  return {
    get: (key: string) => stored.get(key),
    update: (key: string, value: unknown) => {
      stored.set(key, value);
      return Promise.resolve();
    },
  };
}

describe('findVulnerablePackages', () => {
  it('reports each vulnerable version once, however many projects install it', () => {
    const shared: PackageVulnerability[] = [
      { advisoryUrl: 'https://github.com/advisories/GHSA-1', severity: 'moderate' },
      { severity: 'high' },
    ];
    const found = findVulnerablePackages([
      installedPackage('Serilog', [
        install('App', '3.1.1', shared),
        install('Worker', '3.1.1', shared),
        install('Tests', '4.2.0'),
      ]),
    ]);

    assert.deepEqual(found, [{ advisories: 2, id: 'Serilog', severity: 'high', version: '3.1.1' }]);
  });

  it('lists different vulnerable versions of one package separately', () => {
    const found = findVulnerablePackages([
      installedPackage('Serilog', [
        install('App', '3.1.1', [{ severity: 'low' }]),
        install('Worker', '3.2.0', [{ severity: 'critical' }]),
      ]),
    ]);

    assert.deepEqual(
      found.map((entry) => [entry.version, entry.severity]),
      [
        ['3.2.0', 'critical'],
        ['3.1.1', 'low'],
      ],
    );
  });

  it('orders the most severe first, then by name', () => {
    const found = findVulnerablePackages([
      installedPackage('Zed', [install('App', '1.0.0', [{ severity: 'high' }])]),
      installedPackage('Alpha', [install('App', '1.0.0', [{ severity: 'high' }])]),
      installedPackage('Mid', [install('App', '1.0.0', [{ severity: 'critical' }])]),
      installedPackage('Clean', [install('App', '1.0.0')]),
    ]);

    assert.deepEqual(
      found.map((entry) => entry.id),
      ['Mid', 'Alpha', 'Zed'],
    );
  });
});

describe('findUncheckedPackages', () => {
  it('names the feed that cannot report vulnerabilities', () => {
    assert.deepEqual(
      findUncheckedPackages([
        installedPackage('Internal.Lib', [install('App', '2.0.0')], {
          advisoriesUnavailableFrom: 'Local',
        }),
        installedPackage('Serilog', [install('App', '4.2.0')]),
      ]),
      [{ feedName: 'Local', id: 'Internal.Lib' }],
    );
  });
});

describe('startup vulnerability alerts', () => {
  function createCheck(choice: SecurityNotificationChoice = undefined) {
    const state = memoryState();
    const record = {
      disabled: 0,
      messages: [] as { level: SecurityAlertLevel; message: string }[],
      shown: 0,
    };
    let findings: SecurityFindings = { unchecked: [], vulnerable: [] };
    let now = START;
    const check: StartupSecurityCheck = {
      disable: () => {
        record.disabled += 1;
        return Promise.resolve();
      },
      findings: () => Promise.resolve(findings),
      notify: (message, level) => {
        record.messages.push({ level, message });
        return Promise.resolve(choice);
      },
      now: () => now,
      showVulnerable: () => {
        record.shown += 1;
        return Promise.resolve();
      },
      state,
    };

    return {
      check,
      record,
      setFindings: (next: SecurityFindings) => {
        findings = next;
      },
      setNow: (next: number) => {
        now = next;
      },
      state,
    };
  }

  const SERILOG = { advisories: 1, id: 'Serilog', severity: 'critical', version: '3.1.1' } as const;

  it('says which package and how severe, escalating high and critical to an error', async () => {
    const { check, record, setFindings } = createCheck();
    setFindings({ unchecked: [], vulnerable: [SERILOG] });

    await announceNewVulnerabilities(check);

    assert.deepEqual(record.messages, [
      {
        level: 'error',
        message: 'Security: Serilog 3.1.1 has 1 known vulnerability (most severe: critical).',
      },
    ]);

    const moderate = createCheck();
    moderate.setFindings({
      unchecked: [],
      vulnerable: [
        { advisories: 2, id: 'Polly', severity: 'moderate', version: '8.4.0' },
        { advisories: 1, id: 'Dapper', severity: 'low', version: '2.0.0' },
      ],
    });
    await announceNewVulnerabilities(moderate.check);

    assert.deepEqual(moderate.record.messages, [
      {
        level: 'warning',
        message:
          'Security: 2 installed package versions have known vulnerabilities (most severe: moderate): Polly, Dapper.',
      },
    ]);
  });

  it('announces each vulnerability once, and again when an advisory is added or severity rises', async () => {
    const { check, record, setFindings } = createCheck();
    setFindings({ unchecked: [], vulnerable: [SERILOG] });

    await announceNewVulnerabilities(check);
    await announceNewVulnerabilities(check);
    assert.equal(record.messages.length, 1);

    setFindings({ unchecked: [], vulnerable: [{ ...SERILOG, advisories: 2 }] });
    await announceNewVulnerabilities(check);
    assert.equal(record.messages.length, 2);

    setFindings({ unchecked: [], vulnerable: [{ ...SERILOG, advisories: 2, severity: 'high' }] });
    await announceNewVulnerabilities(check);
    assert.equal(record.messages.length, 3);

    // Fixed, then vulnerable again: the user should hear about it.
    setFindings({ unchecked: [], vulnerable: [] });
    await announceNewVulnerabilities(check);
    setFindings({ unchecked: [], vulnerable: [{ ...SERILOG, advisories: 2, severity: 'high' }] });
    await announceNewVulnerabilities(check);
    assert.equal(record.messages.length, 4);
  });

  it('stays quiet without vulnerabilities and follows the chosen action', async () => {
    const quiet = createCheck('show');
    await announceNewVulnerabilities(quiet.check);
    assert.deepEqual(quiet.record.messages, []);

    quiet.setFindings({ unchecked: [], vulnerable: [SERILOG] });
    await announceNewVulnerabilities(quiet.check);
    assert.equal(quiet.record.shown, 1);

    const disabling = createCheck('disable');
    disabling.setFindings({ unchecked: [], vulnerable: [SERILOG] });
    await announceNewVulnerabilities(disabling.check);
    assert.equal(disabling.record.disabled, 1);
    assert.equal(disabling.record.shown, 0);
  });

  it('treats unreadable stored state as nothing announced', async () => {
    const { check, record, setFindings, state } = createCheck();
    await state.update('topMarksNuGetPackageManager.announcedVulnerabilities', 'corrupt');
    setFindings({ unchecked: [], vulnerable: [SERILOG] });

    await announceNewVulnerabilities(check);
    assert.equal(record.messages.length, 1);
  });

  it('adds the packages it could not check, and restarts the reminder clock', async () => {
    const { check, record, setFindings, state } = createCheck();
    setFindings({
      unchecked: [
        { feedName: 'Local', id: 'Internal.A' },
        { feedName: 'Local', id: 'Internal.B' },
      ],
      vulnerable: [SERILOG],
    });

    await announceNewVulnerabilities(check);

    assert.match(
      record.messages[0]?.message ?? '',
      /\(most severe: critical\)\. 2 packages from local folders could not be checked\.$/u,
    );
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), START);
  });

  it('leaves the reminder clock alone when no local package was mentioned', async () => {
    const { check, setFindings, state } = createCheck();
    setFindings({ unchecked: [], vulnerable: [SERILOG] });

    await announceNewVulnerabilities(check);

    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), undefined);
  });
});

describe('local feed reminders', () => {
  const UNCHECKED: readonly UncheckedPackage[] = [
    { feedName: 'Local', id: 'Internal.A' },
    { feedName: 'Shared drop', id: 'Internal.B' },
  ];

  function createReminder(days: number, choice: SecurityNotificationChoice = undefined) {
    const state = memoryState();
    const record = { disabled: 0, messages: [] as string[], shown: 0 };
    let unchecked: readonly UncheckedPackage[] = UNCHECKED;
    let now = START;
    const check: LocalFeedReminderCheck = {
      days,
      disable: () => {
        record.disabled += 1;
        return Promise.resolve();
      },
      findUnchecked: () => Promise.resolve(unchecked),
      notify: (message) => {
        record.messages.push(message);
        return Promise.resolve(choice);
      },
      now: () => now,
      showDetails: () => {
        record.shown += 1;
        return Promise.resolve();
      },
      state,
    };

    return {
      check,
      record,
      setNow: (next: number) => {
        now = next;
      },
      setUnchecked: (next: readonly UncheckedPackage[]) => {
        unchecked = next;
      },
      state,
    };
  }

  it('is off at zero and never touches state', async () => {
    const { check, record, state } = createReminder(0);

    await remindAboutUncheckedPackages(check);
    await remindAboutUncheckedPackages({ ...check, days: -5 });
    await remindAboutUncheckedPackages({ ...check, days: Number.NaN });

    assert.deepEqual(record.messages, []);
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), undefined);
  });

  it('starts the clock on first sight, then reminds once the interval has passed', async () => {
    const { check, record, setNow, state } = createReminder(30);

    await remindAboutUncheckedPackages(check);
    assert.deepEqual(record.messages, []);
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), START);

    setNow(START + 29 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.deepEqual(record.messages, []);

    setNow(START + 30 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.deepEqual(record.messages, [
      '2 installed packages come from local package folders (Local, Shared drop), which report no vulnerability data. Check their dependencies for known vulnerabilities yourself.',
    ]);
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), START + 30 * DAY_MS);

    setNow(START + 45 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.equal(record.messages.length, 1);

    setNow(START + 60 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.equal(record.messages.length, 2);
  });

  it('forgets the clock when no installed package comes from a local folder', async () => {
    const { check, record, setNow, setUnchecked, state } = createReminder(30);
    await remindAboutUncheckedPackages(check);

    setUnchecked([]);
    setNow(START + 10 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), undefined);

    // A local package that returns later starts a fresh interval instead of reminding at once.
    setUnchecked(UNCHECKED);
    setNow(START + 100 * DAY_MS);
    await remindAboutUncheckedPackages(check);
    assert.deepEqual(record.messages, []);
    assert.equal(state.get(LOCAL_FEED_REMINDER_KEY), START + 100 * DAY_MS);
  });

  it('restarts the clock when the stored time is in the future or unreadable', async () => {
    const future = createReminder(30);
    await future.state.update(LOCAL_FEED_REMINDER_KEY, START + 500 * DAY_MS);
    await remindAboutUncheckedPackages(future.check);
    assert.equal(future.state.get(LOCAL_FEED_REMINDER_KEY), START);
    assert.deepEqual(future.record.messages, []);

    const corrupt = createReminder(30);
    await corrupt.state.update(LOCAL_FEED_REMINDER_KEY, 'soon');
    await remindAboutUncheckedPackages(corrupt.check);
    assert.equal(corrupt.state.get(LOCAL_FEED_REMINDER_KEY), START);
  });

  it('opens the details or turns itself off, as chosen', async () => {
    const showing = createReminder(1, 'show');
    await showing.state.update(LOCAL_FEED_REMINDER_KEY, START - DAY_MS);
    await remindAboutUncheckedPackages(showing.check);
    assert.equal(showing.record.shown, 1);
    assert.equal(showing.record.disabled, 0);

    const disabling = createReminder(1, 'disable');
    await disabling.state.update(LOCAL_FEED_REMINDER_KEY, START - DAY_MS);
    await remindAboutUncheckedPackages(disabling.check);
    assert.equal(disabling.record.disabled, 1);
    assert.equal(disabling.record.shown, 0);
  });

  it('words a single package in the singular', async () => {
    const { check, record, setUnchecked, state } = createReminder(1);
    setUnchecked([{ feedName: 'Local', id: 'Internal.A' }]);
    await state.update(LOCAL_FEED_REMINDER_KEY, START - DAY_MS);

    await remindAboutUncheckedPackages(check);

    assert.match(
      record.messages[0] ?? '',
      /^1 installed package comes from local package folders \(Local\)/u,
    );
  });
});
