export type AdminRole = 'owner' | 'manager' | 'supervisor';

export type AdminPermission =
  | 'requests.view'
  | 'requests.update_status'
  | 'requests.reply'
  | 'requests.edit'
  | 'requests.delete'
  | 'providers.view'
  | 'providers.approve'
  | 'providers.suspend'
  | 'providers.edit'
  | 'reports.view'
  | 'staff.manage'
  | 'settings.manage'
  | 'audit.view'
  | 'complaints.view'
  | 'complaints.reply'
  | 'staff_chat.access';

const ALL_PERMISSIONS: readonly AdminPermission[] = [
  'requests.view',
  'requests.update_status',
  'requests.reply',
  'requests.edit',
  'requests.delete',
  'providers.view',
  'providers.approve',
  'providers.suspend',
  'providers.edit',
  'reports.view',
  'staff.manage',
  'settings.manage',
  'audit.view',
  'complaints.view',
  'complaints.reply',
  'staff_chat.access',
];

export const ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  owner: ALL_PERMISSIONS,
  manager: [
    'requests.view',
    'requests.update_status',
    'requests.reply',
    'requests.edit',
    'requests.delete',
    'providers.view',
    'providers.approve',
    'providers.suspend',
    'providers.edit',
    'reports.view',
    'complaints.view',
    'complaints.reply',
    'staff_chat.access',
  ],
  supervisor: [
    'requests.view',
    'requests.update_status',
    'requests.reply',
    'providers.view',
    'complaints.view',
    'complaints.reply',
    'staff_chat.access',
  ],
};

export function isAdminRole(role: string): role is AdminRole {
  return role === 'owner' || role === 'manager' || role === 'supervisor';
}

export function getPermissionsForRole(role: string): AdminPermission[] {
  if (!isAdminRole(role)) return [];
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(role: string, permission: AdminPermission): boolean {
  if (!isAdminRole(role)) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}
