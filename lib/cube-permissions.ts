export const CUSTOMER_PERMISSIONS = {
  "bill.view": "View released bills",
  "bill.download": "Download and print released bills",
  "bill.details": "View bill line details",
  "bill.history": "View prior billing periods",
} as const;

export type CustomerPermission = keyof typeof CUSTOMER_PERMISSIONS;
export const ADMINISTRATOR = "administrator";
export const CUSTOMER = "customer";
export const POWER_USER = "power-user";
export const READ_ONLY = "read-only";

export type CustomerRole = {
  id: string;
  name: string;
  permissions: CustomerPermission[];
  customerId?: string;
};

export type AccessAssignment = {
  roleId: string;
  enabled: boolean;
  customerIds: string[];
  permissions?: CustomerPermission[];
};
