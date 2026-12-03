import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PackageOperationService } from '../extension/packages/packageOperationService';
import type { OperationRequest } from '../extension/packages/packageOperationService';
import type { PackageOperation } from '../extension/packages/packageOperations';
import { diskFileSystem } from './support/diskFileSystem';

const PLAIN_PROJECT = `<Project Sdk="Microsoft.NET.Sdk">\r
  <ItemGroup>\r
    <PackageReference Include="Serilog" Version="4.0.0" />\r
  </ItemGroup>\r
</Project>\r
`;
const CENTRAL_PROJECT = `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Serilog" />
  </ItemGroup>
</Project>
`;
const CENTRAL_PROPS = `<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
    <PackageVersion Include="Serilog" Version="4.0.0" />
  </ItemGroup>
</Project>
`;

const utf8WithMark = (text: string): Buffer =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
const utf16WithMark = (text: string): Buffer => Buffer.from(`\ufeff${text}`, 'utf16le');

function install(id: string, version: string, ...projectLocations: string[]): PackageOperation {
  return { id, kind: 'install', projectLocations, version };
}

/**
 * NuGet's package changes on disk, through the family writer: what the folder check newly refuses,
 * a link swapped in after the checks, and a change that fails part of the way, with each file's
 * encoding kept byte for byte.
 */
describe('NuGet project writes on disk', () => {
  let root: string;
  let workspace: string;
  let outside: string;
  let plain: string;
  let central: string;
  let props: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'nuget-writes-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'home');
    plain = path.join(workspace, 'Plain', 'Plain.csproj');
    central = path.join(workspace, 'central', 'Central', 'Central.csproj');
    props = path.join(workspace, 'central', 'Directory.Packages.props');
    mkdirSync(path.dirname(plain), { recursive: true });
    mkdirSync(path.dirname(central), { recursive: true });
    mkdirSync(outside);
    writeFileSync(plain, utf8WithMark(PLAIN_PROJECT));
    writeFileSync(central, utf16WithMark(CENTRAL_PROJECT));
    writeFileSync(props, CENTRAL_PROPS);
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  function request(
    operations: readonly PackageOperation[],
    beforeWriting: () => void = () => undefined,
  ): OperationRequest & { readonly asked: () => boolean } {
    let asked = false;

    return {
      asked: () => asked,
      confirm: () => {
        asked = true;
        return Promise.resolve(true);
      },
      knownProjects: [],
      operations,
      // Runs once every check has passed and before the first write.
      whileWriting: (_steps, write) => {
        beforeWriting();
        return write(() => false);
      },
    };
  }

  function linkOrSkip(context: Mocha.Context, target: string, link: string): void {
    try {
      symlinkSync(target, link);
    } catch {
      context.skip();
    }
  }

  it('keeps each file’s encoding and byte-order mark when it writes', async () => {
    const service = new PackageOperationService(diskFileSystem(workspace));

    const outcome = await service.execute(request([install('Dapper', '2.1.35', plain, central)]));

    assert.equal(outcome.status, 'applied');
    const plainBytes = readFileSync(plain);
    const centralBytes = readFileSync(central);
    assert.deepEqual([...plainBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.match(plainBytes.toString('utf8'), /Include="Dapper" Version="2\.1\.35" \/>\r\n/u);
    assert.deepEqual([...centralBytes.subarray(0, 2)], [0xff, 0xfe]);
    assert.match(centralBytes.toString('utf16le'), /<PackageReference Include="Dapper" \/>/u);
    assert.match(
      readFileSync(props, 'utf8'),
      /<PackageVersion Include="Dapper" Version="2\.1\.35"/u,
    );
    assert.deepEqual(
      readdirSync(path.dirname(plain)).filter((name) => name.endsWith('.tmp')),
      [],
      'no temporary file is left',
    );
  });

  it('refuses a project file in a folder that is a link out of the workspace, before asking', async function () {
    const away = path.join(outside, 'Away');
    mkdirSync(away);
    writeFileSync(path.join(away, 'Away.csproj'), PLAIN_PROJECT);
    linkOrSkip(this, away, path.join(workspace, 'Away'));
    const service = new PackageOperationService(diskFileSystem(workspace));
    const linked = request([
      install('Dapper', '2.1.35', path.join(workspace, 'Away', 'Away.csproj')),
    ]);

    await assert.rejects(
      service.execute(linked),
      /Away\.csproj is not inside a workspace folder once links are followed/u,
    );
    assert.equal(linked.asked(), false);
    assert.equal(readFileSync(path.join(away, 'Away.csproj'), 'utf8'), PLAIN_PROJECT);
  });

  it('refuses a central Directory.Packages.props above the workspace folder, and writes none of the change', async () => {
    const service = new PackageOperationService(diskFileSystem(path.dirname(central)));
    const above = request([install('Dapper', '2.1.35', central)]);

    await assert.rejects(
      service.execute(above),
      /Directory\.Packages\.props is not inside a workspace folder/u,
    );
    assert.equal(above.asked(), false);
    assert.deepEqual(readFileSync(central), utf16WithMark(CENTRAL_PROJECT));
    assert.equal(readFileSync(props, 'utf8'), CENTRAL_PROPS);
  });

  it('puts every file back byte for byte when a write fails part of the way through', async () => {
    const service = new PackageOperationService(diskFileSystem(workspace));
    // The central file stops being writable after the checks: the two project files before it are
    // written by then, in different encodings.
    const failing = request([install('Dapper', '2.1.35', plain, central)], () => {
      rmSync(props);
      mkdirSync(props);
    });

    await assert.rejects(service.execute(failing), /Files already changed were restored/u);

    assert.deepEqual(readFileSync(plain), utf8WithMark(PLAIN_PROJECT));
    assert.deepEqual(readFileSync(central), utf16WithMark(CENTRAL_PROJECT));
    assert.deepEqual(
      [path.dirname(plain), path.dirname(central)].flatMap((folder) =>
        readdirSync(folder).filter((name) => name.endsWith('.tmp')),
      ),
      [],
    );
  });

  it('refuses a project file swapped for a link after the checks, and leaves what it points at alone', async function () {
    const victim = path.join(outside, 'victim.csproj');
    writeFileSync(victim, 'the user’s own file\n');
    // Links may not be allowed here; find out before the change is under way.
    linkOrSkip(this, victim, path.join(root, 'probe'));
    const service = new PackageOperationService(diskFileSystem(workspace));
    const swapped = request([install('Dapper', '2.1.35', plain)], () => {
      rmSync(plain);
      symlinkSync(victim, plain);
    });

    // The copy kept to put the file back is not read through a link, so nothing is written. A link
    // swapped in after that copy is replaced by the rename instead (the family writer's own test).
    await assert.rejects(service.execute(swapped), /Plain\.csproj is a symbolic link/u);

    assert.equal(readFileSync(victim, 'utf8'), 'the user’s own file\n');
  });
});
