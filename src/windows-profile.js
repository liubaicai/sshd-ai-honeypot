const WINDOWS_PROFILE = Object.freeze({
    computerName: 'WIN-SRV2022',
    osName: 'Microsoft Windows Server 2022 Datacenter',
    version: '10.0.20348.2402',
    buildNumber: '20348',
    banner: 'Microsoft Windows [Version 10.0.20348.2402]',
    systemRoot: 'C:\\Windows',
    systemDirectory: 'C:\\Windows\\System32',
    defaultUser: 'Administrator',
    domain: 'WORKGROUP',
    architecture: 'x64-based PC',
    processors: 4,
    totalMemoryMb: 8192,
    freeMemoryMb: 5104,
    timezone: '(UTC+00:00) Coordinated Universal Time',
    installDate: '3/18/2026, 10:24:13 AM',
    bootTime: '4/13/2026, 9:02:11 AM',
    localAddress: '192.168.56.23',
    dnsSuffix: 'corp.local',
    macAddress: '00-0C-29-3E-5B-7A',
    drives: {
        C: {
            label: 'System',
            serial: '4C3F-8A21',
            totalBytes: 214748364800
        },
        D: {
            label: 'Data',
            serial: '7E2D-11F0',
            totalBytes: 536870912000
        }
    }
});

const WINDOWS_ACCOUNT_ALIASES = Object.freeze({
    administrator: 'Administrator',
    admin: 'Administrator',
    root: 'Administrator',
    ubuntu: 'Administrator',
    centos: 'Administrator',
    debian: 'Administrator',
    kali: 'Administrator',
    ec2user: 'Administrator',
    'ec2-user': 'Administrator',
    azureuser: 'Administrator',
    guest: 'Guest',
    defaultaccount: 'DefaultAccount'
});

function normalizeWindowsUsername(username) {
    const safe = String(username || WINDOWS_PROFILE.defaultUser).replace(/[^a-zA-Z0-9._$-]/g, '');
    return safe || WINDOWS_PROFILE.defaultUser;
}

function extractWindowsLoginName(username) {
    let value = String(username || '').trim();
    if (!value) {
        return WINDOWS_PROFILE.defaultUser;
    }

    value = value.replace(/^['"]|['"]$/g, '');
    if (value.includes('\\')) {
        value = value.split('\\').pop();
    }
    if (value.includes('/')) {
        value = value.split('/').pop();
    }
    if (value.includes('@')) {
        value = value.split('@')[0];
    }

    return normalizeWindowsUsername(value);
}

function resolveWindowsAccountName(username) {
    const extracted = extractWindowsLoginName(username);
    const mapped = WINDOWS_ACCOUNT_ALIASES[extracted.toLowerCase()];
    return mapped || extracted;
}

function formatWindowsIdentity(username) {
    return `${WINDOWS_PROFILE.computerName}\\${resolveWindowsAccountName(username)}`;
}

function getUserProfilePath(username) {
    return `C:\\Users\\${resolveWindowsAccountName(username)}`;
}

function getDriveMetadata(driveLetter) {
    const drive = String(driveLetter || 'C').charAt(0).toUpperCase();
    return WINDOWS_PROFILE.drives[drive] || WINDOWS_PROFILE.drives.C;
}

module.exports = {
    WINDOWS_PROFILE,
    extractWindowsLoginName,
    normalizeWindowsUsername,
    resolveWindowsAccountName,
    formatWindowsIdentity,
    getUserProfilePath,
    getDriveMetadata
};