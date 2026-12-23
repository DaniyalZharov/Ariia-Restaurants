// Client boundary type only — NOT a persisted ServiceRequest entity. A
// future persisted record may gain id/status/createdAt/assignedStaffId/etc,
// but none of that belongs here; this is exactly what the guest's tap sends
// and nothing more.
export type ServiceRequestKind = "call_waiter" | "request_bill";

export type ServiceRequestIntent = {
  restaurantId: string;
  tableId: string;
  kind: ServiceRequestKind;
};
