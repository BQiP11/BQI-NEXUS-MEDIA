# BQI NEXUS MEDIA — Security Rules Specification

## 1. Data Invariants
1. Every document in `trends`, `rights`, `projects`, `jobs`, `schedules`, `reports`, and `settings` MUST belong to a verified `ownerId == request.auth.uid`.
2. User profiles in `/users/{userId}` contain PII (`email`) and MUST only be readable and writable by the profile owner (`request.auth.uid == userId`) or a verified admin document in `/admins/{uid}`.
3. Operators cannot self-assign `role: "admin"` during `/users/{userId}` creation unless already listed in `/admins/{uid}`, and cannot escalate `role` on update.
4. Once a `ProductionProject` reaches terminal `published` state or a `PublishSchedule` reaches terminal `published` state, client mutations to `status` are blocked unless performed by an admin.
5. Every `create` MUST enforce `createdAt == request.time` and `updatedAt == request.time`; every `update` MUST preserve `ownerId` and `createdAt` and enforce `updatedAt == request.time`.
6. Every document ID path variable MUST satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$` and `size() <= 128`).
7. Every string field MUST have an explicit `.size()` ceiling to prevent resource exhaustion.

## 2. The "Dirty Dozen" Adversarial Payloads
1. Unauthenticated read/write to `/projects/{id}` -> `PERMISSION_DENIED`.
2. Unverified email (`email_verified == false`) attempting `create` on `/trends/{id}` -> `PERMISSION_DENIED`.
3. Cross-tenant `get` or `list` on `/rights/{id}` where `ownerId != request.auth.uid` -> `PERMISSION_DENIED`.
4. Shadow field injection (`{ ..., isAdminOverride: true }`) on `/projects/{id}` create or update -> `PERMISSION_DENIED`.
5. Privilege escalation (`{ role: 'admin' }`) during `/users/{uid}` registration -> `PERMISSION_DENIED`.
6. Identity spoofing (`{ ownerId: 'other-uid' }`) on `/schedules/{id}` create -> `PERMISSION_DENIED`.
7. Owner mutation (`{ ownerId: 'attacker' }`) on `/projects/{id}` update -> `PERMISSION_DENIED`.
8. Oversized path ID (`1500` chars) on `/trends/{trendId}` -> `PERMISSION_DENIED`.
9. Oversized string field (`title` > 240 chars or `vnLongScript` > 12000 chars) -> `PERMISSION_DENIED`.
10. Client-forged `createdAt` or `updatedAt` timestamp != `request.time` -> `PERMISSION_DENIED`.
11. Modifying terminal `published` `PublishSchedule` back to `queued` -> `PERMISSION_DENIED`.
12. Querying `/reports` without scoping `ownerId == request.auth.uid` -> `PERMISSION_DENIED`.
