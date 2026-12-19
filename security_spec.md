# TaskFlow Security Specification (Payload-First TDD)

## 1. Data Invariants
1. A non-manager user can never self-assign `role: 'manager'` on `/users/{uid}` creation or update their own `role`.
2. Employee PII (`gmail`, `smsNumber`) lives exclusively in `/employees/{empId}/private/contact` and `/users/{uid}/private/contact`, readable only by managers or the linked owner.
3. Reminders contain recipient contact targets (`recipientTarget`) and are readable only by managers or the matching `recipientUid`.
4. Staff assignees can only perform scoped status transitions on their own tickets (`not_started -> working` via confirmation button 1, `working -> review` via confirmation button 2) and cannot modify terminal (`completed` / `cancelled`) tickets.
5. Every `createdAt` / `updatedAt` timestamp must match server `request.time`.
6. Every document ID passes `isValidId()` (`^[a-zA-Z0-9_-]+$`, length <= 128).
7. Every `allow list` rule evaluates `resource.data` (no blanket `allow list: if isSignedIn()`).
8. Every resource URL starts with `http://` or `https://` to prevent `javascript:` XSS links.
9. Shadow fields (extra keys outside schema) are rejected on create and update.
10. Unverified emails (`email_verified != true`) are rejected from all write operations.

## 2. The "Dirty Dozen" Malicious Payloads
1. **Self-promotion**: Staff creates `/users/{uid}` with `role: "manager"`. -> DENIED.
2. **Role escalation update**: Staff updates `/users/{uid}` changing `role` to `"manager"`. -> DENIED.
3. **Shadow field injection**: User creates ticket with extra field `isAdminApproved: true`. -> DENIED.
4. **ID poisoning**: User writes `/tickets/<150-char-junk-id>`. -> DENIED.
5. **PII snooping**: Staff reads `/employees/emp1/private/contact` belonging to another employee. -> DENIED.
6. **Reminder snooping**: Staff lists `/reminders` without matching `recipientUid == request.auth.uid`. -> DENIED.
7. **Unverified email spoofing**: Caller with email `judeako402@gmail.com` and `email_verified: false` tries manager write. -> DENIED.
8. **State shortcut**: Staff updates ticket directly from `not_started` to `completed`. -> DENIED.
9. **Terminal state tampering**: Staff updates a `completed` ticket back to `working`. -> DENIED.
10. **Client timestamp forgery**: User creates ticket with `createdAt: 2020-01-01T00:00:00Z`. -> DENIED.
11. **XSS resource URL**: User adds resource with `url: "javascript:alert(1)"`. -> DENIED.
12. **Blanket ticket scraping**: Staff lists all `/tickets` without matching `assigneeUid == request.auth.uid`. -> DENIED.
