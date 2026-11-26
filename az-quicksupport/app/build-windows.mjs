import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const roles = [
  ['AZ-Serwis-Pomoc-Klient', 'LIVE'],
  ['AZ-QuickSupport-Serwisant', 'LIVE,OPERATOR'],
];

function releaseSigner(env) {
  const { AZ_SIGNTOOL: tool, AZ_CODESIGN_THUMBPRINT: thumbprint,
    AZ_CODESIGN_DLIB: library, AZ_CODESIGN_METADATA: metadata } = env;
  if (!tool || !isAbsolute(tool)) {
    throw new Error('Ustaw pełną ścieżkę do SignTool w AZ_SIGNTOOL.');
  }
  if (thumbprint && (library || metadata)) {
    throw new Error('Wybierz jeden sposób podpisywania kodu.');
  }

  let identity;
  if (thumbprint && /^[\da-f]{40}$/i.test(thumbprint)) {
    identity = ['/sha1', thumbprint];
    if (env.AZ_CODESIGN_MACHINE_STORE === '1') identity.push('/sm');
  } else if (!thumbprint && library && metadata && isAbsolute(library) && isAbsolute(metadata)) {
    identity = ['/dlib', library, '/dmdf', metadata];
  } else {
    throw new Error('Podaj odcisk certyfikatu lub pełne ścieżki do plików Artifact Signing.');
  }

  const timestamp = env.AZ_CODESIGN_TIMESTAMP || 'http://timestamp.acs.microsoft.com';
  return async file => {
    try {
      await exec(tool, ['sign', '/fd', 'SHA256', '/tr', timestamp, '/td', 'SHA256', ...identity, file]);
      await exec(tool, ['verify', '/pa', '/tw', file]);
    } catch (error) {
      const detail = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
      throw new Error(`Nie udało się podpisać lub zweryfikować pliku ${file}.\n${detail || error.message}`);
    }
  };
}

async function signEngineBinaries(directory, sign) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await signEngineBinaries(path, sign);
    else if (!entry.isFile()) throw new Error(`Niedozwolony element w archiwum silnika: ${entry.name}`);
    else if (/\.(exe|dll|sys|ocx|cpl|scr)$/i.test(entry.name)) await sign(path);
  }
}

async function build([payloadFile, publicOrigin, publicKeyFile, destination, mode, ...extra]) {
  if (!payloadFile || !publicOrigin || !publicKeyFile || !destination
      || (mode !== undefined && mode !== '--signed') || extra.length) {
    throw new Error('Użycie: node build-windows.mjs silnik.zip adres-https klucz-publiczny.pub katalog-wynikowy [--signed]');
  }
  if (process.platform !== 'win32') throw new Error('Pakiet Windows wymaga kompilatora Windows.');
  const sign = mode === '--signed' ? releaseSigner(process.env) : null;

  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.port || origin.pathname !== '/'
      || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('Adres serwera musi być adresem głównym HTTPS na porcie 443.');
  }
  const key = (await readFile(publicKeyFile, 'utf8')).trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key) {
    throw new Error('Podaj plik publicznego klucza serwera RustDesk.');
  }
  const payload = resolve(payloadFile);
  const archive = await open(payload);
  try {
    const signature = Buffer.alloc(4);
    const { bytesRead } = await archive.read(signature, 0, signature.length, 0);
    if (bytesRead !== signature.length || signature.readUInt32LE() !== 0x04034b50) {
      throw new Error('Wskaż archiwum ZIP z silnikiem.');
    }
  } finally {
    await archive.close();
  }
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const tar = join(windows, 'System32', 'tar.exe');
  const { stdout } = await exec(tar, ['-tf', payload]);
  const files = new Set(stdout.split(/\r?\n/).map(name => name.replace(/^\.\//, '')));
  if (!files.has('rustdesk.exe') || !['LICENSE', 'LICENCE', 'LICENSE.txt'].some(name => files.has(name))) {
    throw new Error('Archiwum silnika musi zawierać rustdesk.exe i plik licencji w głównym katalogu.');
  }
  if (files.has('sciter.dll') && !['Sciter-licence.htm', 'src/ui/cm.html', 'src/ui/remote.html']
    .every(name => files.has(name))) {
    throw new Error('Archiwum silnika Sciter musi zawierać licencję Sciter i pliki interfejsu sesji.');
  }
  const framework = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const references = [
    'System.Drawing', 'System.Windows.Forms', 'System.Net.Http', 'System.Web.Extensions',
    'System.IO.Compression', 'System.IO.Compression.FileSystem',
  ];
  await mkdir(destination, { recursive: true });
  const output = await realpath(destination);
  const stage = await realpath(await mkdtemp(join(output, 'az-build-')));
  if (dirname(stage) !== output) throw new Error('Nieprawidłowy katalog tymczasowy kompilacji.');
  try {
    let embeddedPayload = payload;
    if (sign) {
      const engine = join(stage, 'engine');
      await mkdir(engine);
      await exec(tar, ['-xf', payload, '-C', engine]);
      await signEngineBinaries(engine, sign);
      embeddedPayload = join(stage, 'signed-engine.zip');
      const entries = await readdir(engine);
      await exec(tar, ['-a', '-cf', embeddedPayload, '-C', engine, '--', ...entries]);
    }
    const originFile = join(stage, 'origin.txt');
    const keyFile = join(stage, 'key.txt');
    const version = process.env.AZ_QUICKSUPPORT_VERSION;
    const metadata = [];
    if (version !== undefined) {
      if (!/^\d{1,3}\.\d{1,3}\.\d{1,5}$/.test(version)
          || version.split('.').some((value, index) => Number(value) > (index === 2 ? 65535 : 255))) {
        throw new Error('Wersja wydania AZ QuickSupport musi mieć format MSI major.minor.build.');
      }
      const source = join(stage, 'Version.cs');
      await writeFile(source, [
        'using System.Reflection;',
        '[assembly: AssemblyCompany("Serwis @Z")]',
        '[assembly: AssemblyProduct("AZ QuickSupport")]',
        `[assembly: AssemblyVersion("${version}.0")]`,
        `[assembly: AssemblyFileVersion("${version}.0")]`,
        `[assembly: AssemblyInformationalVersion("${version}")]`,
      ].join('\n'));
      metadata.push(source);
    }
    await writeFile(originFile, origin.origin);
    await writeFile(keyFile, key);
    for (const [name, flags] of roles) {
      const program = join(stage, name + '.exe');
      try {
        await exec(join(framework, 'csc.exe'), [
          '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
          `/out:${program}`, `/define:${flags}`,
          ...references.map(reference => `/reference:${join(framework, reference + '.dll')}`),
          `/win32icon:${join(here, '..', name + '.ico')}`,
          `/resource:${join(here, 'logo-az.png')},LogoAz`,
          `/resource:${originFile},SupportOrigin`, `/resource:${keyFile},SupportServerKey`,
          `/resource:${embeddedPayload},DesktopPayload`,
          join(here, 'Preview.cs'), join(here, 'DesktopSession.cs'), ...metadata,
        ], { env: { ...process.env, TMP: stage, TEMP: stage } });
      } catch (error) {
        throw new Error(error.stdout?.trim() || error.message);
      }
      if (sign) await sign(program);
    }
    const written = [];
    try {
      for (const [name] of roles) {
        const target = join(output, name + '.exe');
        await copyFile(join(stage, name + '.exe'), target, constants.COPYFILE_EXCL);
        written.push(target);
      }
    } catch (error) {
      await Promise.all(written.map(target => unlink(target)));
      throw error;
    }
    for (const target of written) console.log(target);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

try {
  await build(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
