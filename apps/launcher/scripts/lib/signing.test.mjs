import { describe, expect, it } from 'vitest';
import { dlibMetadata, hasNetCoreRuntime, isClientFile, parseSignMode, signtoolArgs } from './signing.mjs';

describe('parseSignMode', () => {
  it('is off when REVIVE_SIGN is unset or empty', () => {
    expect(parseSignMode(undefined)).toBe('off');
    expect(parseSignMode('')).toBe('off');
  });

  it('accepts azure and dry-run', () => {
    expect(parseSignMode('azure')).toBe('azure');
    expect(parseSignMode('dry-run')).toBe('dry-run');
  });

  it('rejects anything else rather than building unsigned by mistake', () => {
    expect(() => parseSignMode('1')).toThrow(/REVIVE_SIGN/);
    expect(() => parseSignMode('Azure')).toThrow(/REVIVE_SIGN/);
  });
});

describe('isClientFile', () => {
  it('matches the client in the packaged app and in the Squirrel package', () => {
    expect(
      isClientFile(
        String.raw`C:\Temp\electron-packager\ReviveFPS-win32-x64\resources\client\files\profile\Northstar.dll`,
      ),
    ).toBe(true);
    expect(
      isClientFile(String.raw`C:\Temp\si-1\lib\net45\resources\client\files\root\R2ReviveLauncher.exe`),
    ).toBe(true);
    expect(isClientFile('/lib/net45/resources/client/files/profile/Northstar.dll')).toBe(true);
  });

  it('does not match the launcher itself', () => {
    expect(isClientFile(String.raw`C:\Temp\ReviveFPS-win32-x64\ReviveFPS.exe`)).toBe(false);
    expect(isClientFile(String.raw`C:\Temp\ReviveFPS-win32-x64\ffmpeg.dll`)).toBe(false);
    expect(isClientFile(String.raw`C:\out\make\squirrel.windows\x64\ReviveFPS-Setup.exe`)).toBe(false);
    expect(isClientFile(String.raw`C:\Temp\ReviveFPS-win32-x64\resources\clientsomething\x.dll`)).toBe(false);
  });
});

describe('dlibMetadata', () => {
  it('names the account and profile and leaves only the environment and Azure CLI credentials', () => {
    const metadata = dlibMetadata({
      endpoint: 'https://signing.test',
      name: 'an-account',
      profile: 'a-profile',
    });
    expect(metadata).toMatchObject({
      Endpoint: 'https://signing.test',
      CodeSigningAccountName: 'an-account',
      CertificateProfileName: 'a-profile',
    });
    expect(metadata.ExcludeCredentials).not.toContain('AzureCliCredential');
    expect(metadata.ExcludeCredentials).not.toContain('EnvironmentCredential');
    expect(metadata.ExcludeCredentials).toContain('InteractiveBrowserCredential');
  });
});

describe('signtoolArgs', () => {
  it('signs SHA-256 with an RFC 3161 timestamp through the dlib, file last', () => {
    const args = signtoolArgs(
      { dlib: 'C:\\d\\Azure.CodeSigning.Dlib.dll', metadata: 'C:\\m.json', description: 'ReviveFPS' },
      'C:\\a b\\x.exe',
    );
    expect(args[0]).toBe('sign');
    expect(args.at(-1)).toBe('C:\\a b\\x.exe');
    const flag = (/** @type {string} */ name) => args[args.indexOf(name) + 1];
    expect(flag('/fd')).toBe('SHA256');
    expect(flag('/td')).toBe('SHA256');
    expect(flag('/tr')).toBe('http://timestamp.acs.microsoft.com');
    expect(flag('/dlib')).toBe('C:\\d\\Azure.CodeSigning.Dlib.dll');
    expect(flag('/dmdf')).toBe('C:\\m.json');
    expect(flag('/d')).toBe('ReviveFPS');
  });
});

describe('hasNetCoreRuntime', () => {
  const listing = [
    'Microsoft.AspNetCore.App 10.0.2 [C:\\Program Files\\dotnet\\shared\\Microsoft.AspNetCore.App]',
    'Microsoft.NETCore.App 8.0.7 [C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App]',
    'Microsoft.WindowsDesktop.App 10.0.2 [C:\\Program Files\\dotnet\\shared\\Microsoft.WindowsDesktop.App]',
  ].join('\r\n');

  it('needs Microsoft.NETCore.App itself at the major version or later', () => {
    expect(hasNetCoreRuntime(listing, 10)).toBe(false);
    expect(hasNetCoreRuntime(listing, 8)).toBe(true);
    expect(hasNetCoreRuntime(`${listing}\r\nMicrosoft.NETCore.App 10.0.14 [x]`, 10)).toBe(true);
    expect(hasNetCoreRuntime('Microsoft.NETCore.App 11.0.0 [x]\n', 10)).toBe(true);
    expect(hasNetCoreRuntime('', 10)).toBe(false);
  });
});
