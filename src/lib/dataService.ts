import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  ORG_ID,
} from './firebase';
import {
  addDaysIso,
  buildConfirmUrl,
  clip,
  emailToKey,
  formatShortDate,
  generateId,
  generateTicketCode,
  generateToken,
} from './format';
import {
  MAX_LEN,
  URL_REGEX,
  type AdvanceOnMode,
  type Announcement,
  type AnnouncementPriority,
  type AutoAssignMode,
  type Department,
  type Employee,
  type Goal,
  type GoalPhase,
  type GoalTemplate,
  type GoalTemplatePhase,
  type InviteRecord,
  type PrivateContact,
  type Reminder,
  type ReminderRules,
  type ResourceCategory,
  type ResourceItem,
  type Ticket,
  type TicketActivity,
  type TicketActivityAction,
  type TicketPriority,
  type TicketSubtask,
  type UserProfile,
  type UserRole,
} from '../types';

export const DEFAULT_REMINDER_RULES: ReminderRules = {
  unconfirmedAfterHours: 4,
  dueSoonBeforeHours: 24,
};

function appendActivityInBatch(
  batch: ReturnType<typeof writeBatch>,
  params: {
    ticketId: string;
    action: TicketActivityAction;
    actorUid: string;
    actorName: string;
    detail?: string;
  }
) {
  const eventId = generateId('act');
  batch.set(doc(db, 'tickets', params.ticketId, 'activity', eventId), {
    orgId: ORG_ID,
    ticketId: params.ticketId,
    action: params.action,
    actorName: clip(params.actorName || 'User', MAX_LEN.NAME),
    actorUid: clip(params.actorUid, MAX_LEN.ID),
    detail: clip(params.detail ?? '', MAX_LEN.ACTIVITY_DETAIL),
    createdAt: serverTimestamp(),
  });
}

// ------------------------------------------------------------
// User Profile Initialization + Automatic Verified-Gmail Invite Linking
// ------------------------------------------------------------
export async function ensureUserProfile(user: User): Promise<{
  profile: UserProfile;
  contact: PrivateContact;
  autoLinkedEmployeeName?: string;
}> {
  const userRef = doc(db, 'users', user.uid);
  const contactRef = doc(db, 'users', user.uid, 'private', 'contact');
  const isBootstrapAdmin =
    Boolean(user.emailVerified) &&
    (user.email ?? '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

  let matchedInvite: InviteRecord | null = null;
  if (user.emailVerified && user.email) {
    try {
      const key = emailToKey(user.email);
      const invSnap = await getDoc(doc(db, 'invites', key));
      if (invSnap.exists()) {
        matchedInvite = invSnap.data() as InviteRecord;
      }
    } catch {
      // No invite or not accessible; proceed normally
    }
  }

  let profile: UserProfile | null = null;
  let autoLinkedEmployeeName: string | undefined;

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data() as Omit<UserProfile, 'uid'>;
      profile = { uid: user.uid, ...data };

      // Auto-link an existing unlinked user profile if a matching invite exists
      if (!profile.employeeId && matchedInvite) {
        const nextRole: UserRole = isBootstrapAdmin ? 'manager' : matchedInvite.role;
        const batch = writeBatch(db);
        batch.update(userRef, {
          employeeId: matchedInvite.employeeId,
          role: nextRole,
          departmentId: matchedInvite.departmentId,
          jobTitle: matchedInvite.jobTitle || profile.jobTitle,
          updatedAt: serverTimestamp(),
        });
        const empSnap = await getDoc(doc(db, 'employees', matchedInvite.employeeId));
        if (empSnap.exists()) {
          const empData = empSnap.data() as Omit<Employee, 'id'>;
          if (!empData.linkedUid) {
            batch.update(doc(db, 'employees', matchedInvite.employeeId), {
              linkedUid: user.uid,
              updatedAt: serverTimestamp(),
            });
          }
          autoLinkedEmployeeName = empData.name;
        }
        await batch.commit();
        profile = {
          ...profile,
          employeeId: matchedInvite.employeeId,
          role: nextRole,
          departmentId: matchedInvite.departmentId,
          jobTitle: matchedInvite.jobTitle || profile.jobTitle,
        };
      }
    } else {
      const displayName = clip(
        user.displayName || user.email?.split('@')[0] || 'Team Member',
        MAX_LEN.NAME
      );
      const role: UserRole = isBootstrapAdmin
        ? 'manager'
        : matchedInvite?.role ?? 'staff';
      const empId = matchedInvite?.employeeId ?? '';
      const deptId = matchedInvite?.departmentId ?? '';
      const jobTitle =
        matchedInvite?.jobTitle ||
        (isBootstrapAdmin ? 'Operations Manager' : 'Team Member');

      const newProfile = {
        orgId: ORG_ID,
        displayName,
        role,
        departmentId: deptId,
        jobTitle,
        employeeId: empId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const batch = writeBatch(db);
      batch.set(userRef, newProfile);
      if (empId) {
        const empSnap = await getDoc(doc(db, 'employees', empId));
        if (empSnap.exists()) {
          const empData = empSnap.data() as Omit<Employee, 'id'>;
          if (!empData.linkedUid) {
            batch.update(doc(db, 'employees', empId), {
              linkedUid: user.uid,
              updatedAt: serverTimestamp(),
            });
          }
          autoLinkedEmployeeName = empData.name;
        }
      }
      await batch.commit();

      profile = {
        uid: user.uid,
        orgId: 'main',
        displayName,
        role,
        departmentId: deptId,
        jobTitle,
        employeeId: empId,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
  }

  let contact: PrivateContact = { gmail: user.email ?? '', smsNumber: '' };
  try {
    const cSnap = await getDoc(contactRef);
    if (cSnap.exists()) {
      contact = cSnap.data() as PrivateContact;
    } else {
      const newContact = {
        gmail: clip(user.email ?? '', MAX_LEN.GMAIL),
        smsNumber: '',
        updatedAt: serverTimestamp(),
      };
      await setDoc(contactRef, newContact);
      contact = { gmail: newContact.gmail, smsNumber: '' };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}/private/contact`);
  }

  return { profile: profile!, contact, autoLinkedEmployeeName };
}

export async function updateUserRole(
  uid: string,
  updates: { role: UserRole; departmentId: string; jobTitle: string }
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid), {
      role: updates.role,
      departmentId: clip(updates.departmentId, MAX_LEN.ID),
      jobTitle: clip(updates.jobTitle, MAX_LEN.JOB_TITLE),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

// ------------------------------------------------------------
// Departments
// ------------------------------------------------------------
export async function saveDepartment(
  actorUid: string,
  input: { id?: string; name: string; description: string; leadEmployeeId: string }
): Promise<string> {
  const name = clip(input.name, MAX_LEN.DEPT_NAME);
  if (!name) throw new Error('Department name is required.');

  const deptId = input.id || generateId('dept');
  const ref = doc(db, 'departments', deptId);
  try {
    if (input.id) {
      await updateDoc(ref, {
        name,
        description: clip(input.description, MAX_LEN.DEPT_DESC),
        leadEmployeeId: clip(input.leadEmployeeId, MAX_LEN.ID),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        orgId: ORG_ID,
        name,
        description: clip(input.description, MAX_LEN.DEPT_DESC),
        leadEmployeeId: clip(input.leadEmployeeId, MAX_LEN.ID),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return deptId;
  } catch (error) {
    handleFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `departments/${deptId}`
    );
  }
}

export async function deleteDepartment(deptId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'departments', deptId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `departments/${deptId}`);
  }
}

// ------------------------------------------------------------
// Employees (PII Split + Auto-Link Invite Sync)
// ------------------------------------------------------------
export async function saveEmployee(
  actorUid: string,
  input: {
    id?: string;
    name: string;
    gmail: string;
    smsNumber: string;
    previousGmail?: string;
    role: UserRole;
    departmentId: string;
    jobTitle: string;
    active: boolean;
    linkedUid: string;
  }
): Promise<string> {
  const name = clip(input.name, MAX_LEN.NAME);
  const gmail = clip(input.gmail, MAX_LEN.GMAIL);
  const smsNumber = clip(input.smsNumber, MAX_LEN.SMS);
  if (!name) throw new Error('Employee name is required.');
  if (!gmail || !gmail.includes('@')) throw new Error('Valid Gmail address is required.');
  if (!smsNumber) throw new Error('SMS phone number is required.');

  const empId = input.id || generateId('emp');
  const empRef = doc(db, 'employees', empId);
  const contactRef = doc(db, 'employees', empId, 'private', 'contact');
  const inviteKey = emailToKey(gmail);
  const inviteRef = doc(db, 'invites', inviteKey);

  try {
    const batch = writeBatch(db);
    if (input.id) {
      batch.update(empRef, {
        name,
        role: input.role,
        departmentId: clip(input.departmentId, MAX_LEN.ID),
        jobTitle: clip(input.jobTitle, MAX_LEN.JOB_TITLE),
        active: Boolean(input.active),
        linkedUid: clip(input.linkedUid, MAX_LEN.ID),
        updatedAt: serverTimestamp(),
      });
      batch.update(contactRef, {
        gmail,
        smsNumber,
        updatedAt: serverTimestamp(),
      });
      if (input.previousGmail && emailToKey(input.previousGmail) !== inviteKey) {
        batch.delete(doc(db, 'invites', emailToKey(input.previousGmail)));
      }
    } else {
      batch.set(empRef, {
        orgId: ORG_ID,
        name,
        role: input.role,
        departmentId: clip(input.departmentId, MAX_LEN.ID),
        jobTitle: clip(input.jobTitle, MAX_LEN.JOB_TITLE),
        active: Boolean(input.active),
        linkedUid: clip(input.linkedUid, MAX_LEN.ID),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(contactRef, {
        gmail,
        smsNumber,
        updatedAt: serverTimestamp(),
      });
    }

    // Keep normalized-Gmail invite record in sync for automatic sign-in linking
    const existingInvite = await getDoc(inviteRef);
    if (existingInvite.exists()) {
      batch.update(inviteRef, {
        employeeId: empId,
        departmentId: clip(input.departmentId, MAX_LEN.ID),
        role: input.role,
        jobTitle: clip(input.jobTitle, MAX_LEN.JOB_TITLE),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(inviteRef, {
        orgId: ORG_ID,
        employeeId: empId,
        departmentId: clip(input.departmentId, MAX_LEN.ID),
        role: input.role,
        jobTitle: clip(input.jobTitle, MAX_LEN.JOB_TITLE),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return empId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `employees/${empId}`);
  }
}

export async function deleteEmployee(empId: string, gmail?: string): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'employees', empId, 'private', 'contact'));
    batch.delete(doc(db, 'employees', empId));
    if (gmail) {
      batch.delete(doc(db, 'invites', emailToKey(gmail)));
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `employees/${empId}`);
  }
}

export async function fetchEmployeeContacts(
  employees: Employee[],
  isManager: boolean,
  currentUid: string
): Promise<Record<string, PrivateContact>> {
  const out: Record<string, PrivateContact> = {};
  const allowed = employees.filter((e) => isManager || (e.linkedUid && e.linkedUid === currentUid));
  await Promise.all(
    allowed.map(async (emp) => {
      try {
        const snap = await getDoc(doc(db, 'employees', emp.id, 'private', 'contact'));
        if (snap.exists()) {
          out[emp.id] = snap.data() as PrivateContact;
        }
      } catch {
        // Unauthorized contact doc skipped
      }
    })
  );
  return out;
}

export async function loadWorkspaceUsers(): Promise<UserProfile[]> {
  try {
    const q = query(collection(db, 'users'), where('orgId', '==', ORG_ID), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<UserProfile, 'uid'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

// ------------------------------------------------------------
// Reminder Rules Config (/meta/reminderRules)
// ------------------------------------------------------------
export async function loadReminderRules(): Promise<ReminderRules> {
  try {
    const snap = await getDoc(doc(db, 'meta', 'reminderRules'));
    if (snap.exists()) {
      const d = snap.data() as ReminderRules;
      return {
        unconfirmedAfterHours: Number(d.unconfirmedAfterHours) || 4,
        dueSoonBeforeHours: Number(d.dueSoonBeforeHours) || 24,
        updatedBy: d.updatedBy,
        updatedAt: d.updatedAt,
      };
    }
    return DEFAULT_REMINDER_RULES;
  } catch {
    return DEFAULT_REMINDER_RULES;
  }
}

export async function saveReminderRules(
  actorUid: string,
  rules: { unconfirmedAfterHours: number; dueSoonBeforeHours: number }
): Promise<ReminderRules> {
  const cleanUnconfirmed = Math.min(168, Math.max(1, Math.round(rules.unconfirmedAfterHours || 4)));
  const cleanDueSoon = Math.min(168, Math.max(1, Math.round(rules.dueSoonBeforeHours || 24)));
  const ref = doc(db, 'meta', 'reminderRules');
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        unconfirmedAfterHours: cleanUnconfirmed,
        dueSoonBeforeHours: cleanDueSoon,
        updatedBy: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        unconfirmedAfterHours: cleanUnconfirmed,
        dueSoonBeforeHours: cleanDueSoon,
        updatedBy: actorUid,
        updatedAt: serverTimestamp(),
      });
    }
    return { unconfirmedAfterHours: cleanUnconfirmed, dueSoonBeforeHours: cleanDueSoon };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'meta/reminderRules');
  }
}

// ------------------------------------------------------------
// Ticket + Dual Email/SMS Reminder Dispatch Helpers
// ------------------------------------------------------------
function buildReminderPayloads(params: {
  actorUid: string;
  ticketId: string;
  ticketCode: string;
  ticketTitle: string;
  instructions: string;
  deadline: string;
  phaseLabel: string;
  confirmToken: string;
  recipientId: string;
  recipientName: string;
  recipientUid: string;
  gmail: string;
  smsNumber: string;
  isNudge?: boolean;
  nudgeReason?: string;
}) {
  const url = buildConfirmUrl(params.confirmToken);
  const dueText = formatShortDate(params.deadline);
  const phaseSuffix = params.phaseLabel ? ` (Phase ${params.phaseLabel})` : '';
  const prefix = params.isNudge ? 'Follow-Up Nudge' : 'Assigned';
  const nudgeLine = params.nudgeReason ? `\nStatus alert: ${params.nudgeReason}.` : '';
  const emailId = generateId('rem');
  const smsId = generateId('rem');

  const emailDoc = {
    orgId: ORG_ID,
    ticketId: params.ticketId,
    ticketCode: params.ticketCode,
    ticketTitle: params.ticketTitle,
    instructions: clip(params.instructions, MAX_LEN.INSTRUCTIONS),
    deadline: clip(params.deadline, 40),
    phaseLabel: clip(params.phaseLabel, 40),
    recipientId: clip(params.recipientId, MAX_LEN.ID),
    recipientName: clip(params.recipientName, MAX_LEN.NAME),
    recipientUid: clip(params.recipientUid, MAX_LEN.ID),
    recipientTarget: clip(
      params.gmail || `${params.recipientName.toLowerCase().replace(/\s+/g, '.')}@company.com`,
      MAX_LEN.GMAIL
    ),
    channel: 'email' as const,
    subject: clip(`[${params.ticketCode}] ${prefix}: ${params.ticketTitle}${phaseSuffix}`, MAX_LEN.SUBJECT),
    messageBody: clip(
      `Hi ${params.recipientName},\n\n${
        params.isNudge
          ? `Friendly follow-up on ticket ${params.ticketCode}: ${params.ticketTitle}${phaseSuffix}.${nudgeLine}`
          : `You have been assigned ticket ${params.ticketCode}: ${params.ticketTitle}${phaseSuffix}.`
      }\n\nDeadline: ${dueText}\nInstructions: ${params.instructions || 'See ticket details for full scope.'}\n\nPlease use the two confirmation buttons below or open your tracking link:\n${url}\n\n1. Confirm Received & Start Work — starts live tracking.\n2. Confirm Work Done & Open for Review — stops tracking and attaches optional proof-of-work.`,
      MAX_LEN.MESSAGE_BODY
    ),
    confirmToken: params.confirmToken,
    deliveryStatus: 'sent' as const,
    startedAt: '',
    submittedAt: '',
    createdBy: params.actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const smsDoc = {
    orgId: ORG_ID,
    ticketId: params.ticketId,
    ticketCode: params.ticketCode,
    ticketTitle: params.ticketTitle,
    instructions: clip(params.instructions, MAX_LEN.INSTRUCTIONS),
    deadline: clip(params.deadline, 40),
    phaseLabel: clip(params.phaseLabel, 40),
    recipientId: clip(params.recipientId, MAX_LEN.ID),
    recipientName: clip(params.recipientName, MAX_LEN.NAME),
    recipientUid: clip(params.recipientUid, MAX_LEN.ID),
    recipientTarget: clip(params.smsNumber || 'Not provided', MAX_LEN.SMS),
    channel: 'sms' as const,
    subject: '',
    messageBody: clip(
      `TaskFlow ${params.isNudge ? 'NUDGE ' : ''}${params.ticketCode}${phaseSuffix}: "${params.ticketTitle}" due ${dueText}.${
        params.nudgeReason ? ` (${params.nudgeReason})` : ''
      } Tap Confirm Start or Confirm Done: ${url}`,
      MAX_LEN.MESSAGE_BODY
    ),
    confirmToken: params.confirmToken,
    deliveryStatus: 'sent' as const,
    startedAt: '',
    submittedAt: '',
    createdBy: params.actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  return { emailId, emailDoc, smsId, smsDoc };
}

export async function createTicketWithReminders(
  actorUid: string,
  actorName: string,
  input: {
    title: string;
    instructions: string;
    priority: TicketPriority;
    departmentId: string;
    assignee?: Employee | null;
    assigneeGmail?: string;
    assigneeSms?: string;
    deadline: string;
    goalId?: string;
    phaseId?: string;
    phaseLabel?: string;
  }
): Promise<{ ticketId: string; ticketCode: string; confirmToken: string }> {
  const title = clip(input.title, MAX_LEN.TITLE);
  if (!title) throw new Error('Ticket title is required.');

  const ticketId = generateId('tkt');
  const code = generateTicketCode();
  const confirmToken = generateToken();
  const assignee = input.assignee ?? null;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'tickets', ticketId), {
      orgId: ORG_ID,
      code,
      title,
      instructions: clip(input.instructions, MAX_LEN.INSTRUCTIONS),
      status: 'not_started',
      priority: input.priority,
      departmentId: clip(input.departmentId || assignee?.departmentId || '', MAX_LEN.ID),
      assigneeId: clip(assignee?.id ?? '', MAX_LEN.ID),
      assigneeName: clip(assignee?.name ?? 'Unassigned', MAX_LEN.NAME),
      assigneeUid: clip(assignee?.linkedUid ?? '', MAX_LEN.ID),
      deadline: clip(input.deadline, 40),
      goalId: clip(input.goalId ?? '', MAX_LEN.ID),
      phaseId: clip(input.phaseId ?? '', MAX_LEN.ID),
      phaseLabel: clip(input.phaseLabel ?? '', 40),
      confirmToken,
      receivedConfirmedAt: '',
      trackingStartedAt: '',
      workSubmittedAt: '',
      completedAt: '',
      elapsedSeconds: 0,
      reviewNote: '',
      proofUrl: '',
      completionNote: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'confirmTokens', confirmToken), {
      orgId: ORG_ID,
      ticketId,
      assigneeUid: clip(assignee?.linkedUid ?? '', MAX_LEN.ID),
      createdBy: actorUid,
      createdAt: serverTimestamp(),
    });

    appendActivityInBatch(batch, {
      ticketId,
      action: 'created',
      actorUid,
      actorName,
      detail: assignee
        ? `Assigned to ${assignee.name} and dispatched Gmail/SMS reminders.`
        : 'Created unassigned ticket.',
    });

    if (assignee) {
      const { emailId, emailDoc, smsId, smsDoc } = buildReminderPayloads({
        actorUid,
        ticketId,
        ticketCode: code,
        ticketTitle: title,
        instructions: input.instructions,
        deadline: input.deadline,
        phaseLabel: input.phaseLabel ?? '',
        confirmToken,
        recipientId: assignee.id,
        recipientName: assignee.name,
        recipientUid: assignee.linkedUid,
        gmail: input.assigneeGmail || assignee.gmail || '',
        smsNumber: input.assigneeSms || assignee.smsNumber || '',
      });
      batch.set(doc(db, 'reminders', emailId), emailDoc);
      batch.set(doc(db, 'reminders', smsId), smsDoc);
    }

    await batch.commit();
    return { ticketId, ticketCode: code, confirmToken };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `tickets/${ticketId}`);
  }
}

export async function resendTicketReminders(
  actorUid: string,
  actorName: string,
  ticket: Ticket,
  assignee: Employee,
  gmail: string,
  smsNumber: string,
  opts?: { isNudge?: boolean; nudgeReason?: string }
): Promise<void> {
  try {
    const batch = writeBatch(db);
    const { emailId, emailDoc, smsId, smsDoc } = buildReminderPayloads({
      actorUid,
      ticketId: ticket.id,
      ticketCode: ticket.code,
      ticketTitle: ticket.title,
      instructions: ticket.instructions,
      deadline: ticket.deadline,
      phaseLabel: ticket.phaseLabel,
      confirmToken: ticket.confirmToken,
      recipientId: assignee.id,
      recipientName: assignee.name,
      recipientUid: assignee.linkedUid,
      gmail,
      smsNumber,
      isNudge: opts?.isNudge,
      nudgeReason: opts?.nudgeReason,
    });
    batch.set(doc(db, 'reminders', emailId), emailDoc);
    batch.set(doc(db, 'reminders', smsId), smsDoc);
    appendActivityInBatch(batch, {
      ticketId: ticket.id,
      action: opts?.isNudge ? 'nudged' : 'reminded',
      actorUid,
      actorName,
      detail: opts?.isNudge
        ? `Sent follow-up nudge to ${assignee.name} (${opts.nudgeReason || 'reminder'}).`
        : `Resent Email & SMS reminders to ${assignee.name}.`,
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'reminders');
  }
}

export async function updateTicketDetails(
  actorUid: string,
  actorName: string,
  ticketId: string,
  updates: {
    title: string;
    instructions: string;
    priority: TicketPriority;
    deadline: string;
    departmentId: string;
    assigneeId: string;
    assigneeName: string;
    assigneeUid: string;
    confirmToken: string;
  }
): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tickets', ticketId), {
      title: clip(updates.title, MAX_LEN.TITLE),
      instructions: clip(updates.instructions, MAX_LEN.INSTRUCTIONS),
      priority: updates.priority,
      deadline: clip(updates.deadline, 40),
      departmentId: clip(updates.departmentId, MAX_LEN.ID),
      assigneeId: clip(updates.assigneeId, MAX_LEN.ID),
      assigneeName: clip(updates.assigneeName, MAX_LEN.NAME),
      assigneeUid: clip(updates.assigneeUid, MAX_LEN.ID),
      updatedAt: serverTimestamp(),
    });
    if (updates.confirmToken) {
      batch.update(doc(db, 'confirmTokens', updates.confirmToken), {
        assigneeUid: clip(updates.assigneeUid, MAX_LEN.ID),
      });
    }
    appendActivityInBatch(batch, {
      ticketId,
      action: 'edited',
      actorUid,
      actorName,
      detail: `Updated details (assigned: ${updates.assigneeName}, priority: ${updates.priority}).`,
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tickets/${ticketId}`);
  }
}

export async function deleteTicket(ticket: Ticket): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'tickets', ticket.id));
    if (ticket.confirmToken) {
      batch.delete(doc(db, 'confirmTokens', ticket.confirmToken));
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tickets/${ticket.id}`);
  }
}

export async function fetchTicketActivity(ticketId: string): Promise<TicketActivity[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'tickets', ticketId, 'activity'),
        where('orgId', '==', ORG_ID),
        limit(50)
      )
    );
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<TicketActivity, 'id'>) }))
      .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `tickets/${ticketId}/activity`);
  }
}

export async function addTicketComment(params: {
  ticketId: string;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  body: string;
}): Promise<string> {
  const body = clip(params.body, MAX_LEN.COMMENT);
  if (!body) throw new Error('Comment cannot be empty.');
  const commentId = generateId('cmt');
  try {
    await setDoc(doc(db, 'tickets', params.ticketId, 'comments', commentId), {
      orgId: ORG_ID,
      ticketId: params.ticketId,
      authorUid: params.authorUid,
      authorName: clip(params.authorName, MAX_LEN.NAME),
      authorRole: params.authorRole,
      body,
      createdAt: serverTimestamp(),
    });
    return commentId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `tickets/${params.ticketId}/comments/${commentId}`);
  }
}

export async function deleteTicketComment(ticketId: string, commentId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'tickets', ticketId, 'comments', commentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tickets/${ticketId}/comments/${commentId}`);
  }
}

export async function addTicketSubtask(params: {
  ticketId: string;
  title: string;
  actorUid: string;
  existingCount: number;
  existingDone: number;
}): Promise<string> {
  const title = clip(params.title, MAX_LEN.SUBTASK_TITLE);
  if (!title) throw new Error('Subtask title cannot be empty.');
  const subtaskId = generateId('sub');
  const nextTotal = Math.min(200, params.existingCount + 1);
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'tickets', params.ticketId, 'subtasks', subtaskId), {
      orgId: ORG_ID,
      ticketId: params.ticketId,
      title,
      done: false,
      order: nextTotal,
      doneByName: '',
      doneAt: '',
      createdBy: params.actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'tickets', params.ticketId), {
      subtaskTotal: nextTotal,
      subtaskDone: Math.min(nextTotal, Math.max(0, params.existingDone)),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return subtaskId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `tickets/${params.ticketId}/subtasks/${subtaskId}`);
  }
}

export async function toggleTicketSubtask(params: {
  ticketId: string;
  subtask: TicketSubtask;
  nextDone: boolean;
  actorName: string;
  currentDoneCount: number;
}): Promise<void> {
  const nextDoneCount = Math.max(
    0,
    Math.min(200, params.currentDoneCount + (params.nextDone ? 1 : -1))
  );
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tickets', params.ticketId, 'subtasks', params.subtask.id), {
      done: params.nextDone,
      doneByName: params.nextDone ? clip(params.actorName, MAX_LEN.NAME) : '',
      doneAt: params.nextDone ? new Date().toISOString() : '',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'tickets', params.ticketId), {
      subtaskDone: nextDoneCount,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `tickets/${params.ticketId}/subtasks/${params.subtask.id}`
    );
  }
}

export async function deleteTicketSubtask(params: {
  ticketId: string;
  subtask: TicketSubtask;
  existingCount: number;
  existingDone: number;
}): Promise<void> {
  const nextTotal = Math.max(0, params.existingCount - 1);
  const nextDone = Math.max(0, Math.min(nextTotal, params.existingDone - (params.subtask.done ? 1 : 0)));
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'tickets', params.ticketId, 'subtasks', params.subtask.id));
    batch.update(doc(db, 'tickets', params.ticketId), {
      subtaskTotal: nextTotal,
      subtaskDone: nextDone,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `tickets/${params.ticketId}/subtasks/${params.subtask.id}`
    );
  }
}

export async function bulkUpdateTickets(params: {
  actorUid: string;
  actorName: string;
  tickets: Ticket[];
  action: 'reassign' | 'complete' | 'cancel';
  assignee?: Employee | null;
}): Promise<void> {
  if (params.tickets.length === 0) return;
  const nowIso = new Date().toISOString();
  try {
    const batch = writeBatch(db);
    for (const t of params.tickets) {
      if (params.action === 'reassign') {
        const emp = params.assignee ?? null;
        batch.update(doc(db, 'tickets', t.id), {
          assigneeId: clip(emp?.id ?? '', MAX_LEN.ID),
          assigneeName: clip(emp?.name ?? 'Unassigned', MAX_LEN.NAME),
          assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
          departmentId: clip(emp?.departmentId || t.departmentId, MAX_LEN.ID),
          updatedAt: serverTimestamp(),
        });
        if (t.confirmToken) {
          batch.update(doc(db, 'confirmTokens', t.confirmToken), {
            assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
          });
        }
        appendActivityInBatch(batch, {
          ticketId: t.id,
          action: 'edited',
          actorUid: params.actorUid,
          actorName: params.actorName,
          detail: emp ? `Bulk reassigned to ${emp.name}.` : 'Bulk unassigned.',
        });
      } else if (params.action === 'complete') {
        if (t.status === 'completed' || t.status === 'cancelled') continue;
        batch.update(doc(db, 'tickets', t.id), {
          status: 'completed',
          completedAt: nowIso,
          trackingStartedAt: '',
          updatedAt: serverTimestamp(),
        });
        appendActivityInBatch(batch, {
          ticketId: t.id,
          action: 'approved',
          actorUid: params.actorUid,
          actorName: params.actorName,
          detail: 'Marked completed via bulk action.',
        });
      } else if (params.action === 'cancel') {
        if (t.status === 'cancelled') continue;
        batch.update(doc(db, 'tickets', t.id), {
          status: 'cancelled',
          trackingStartedAt: '',
          updatedAt: serverTimestamp(),
        });
        appendActivityInBatch(batch, {
          ticketId: t.id,
          action: 'cancelled',
          actorUid: params.actorUid,
          actorName: params.actorName,
          detail: 'Cancelled via bulk action.',
        });
      }
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'tickets/bulk');
  }
}

export interface LaunchedDispatchMeta {
  ticketId: string;
  ticketCode: string;
  ticketTitle: string;
  instructions: string;
  deadline: string;
  phaseLabel: string;
  confirmToken: string;
  recipientName: string;
  recipientEmail: string;
  recipientPhone: string;
}

// ------------------------------------------------------------
// Two-Button Confirmation Engine & Phase Auto-Progression
// ------------------------------------------------------------
async function advanceGoalToNextPhaseInBatch(params: {
  batch: ReturnType<typeof writeBatch>;
  actorUid: string;
  actorName: string;
  goalId: string;
  currentPhaseId: string;
  currentAssigneeId: string;
  currentAssigneeName: string;
  currentAssigneeUid: string;
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
}): Promise<{ advancedToLabel: string | null; goalCompleted: boolean; launchedDispatch?: LaunchedDispatchMeta | null }> {
  const goalSnap = await getDoc(doc(db, 'goals', params.goalId));
  if (!goalSnap.exists()) return { advancedToLabel: null, goalCompleted: false };
  const goal = { id: goalSnap.id, ...(goalSnap.data() as Omit<Goal, 'id'>) };

  const phasesSnap = await getDocs(
    query(
      collection(db, 'goals', params.goalId, 'phases'),
      where('orgId', '==', ORG_ID),
      limit(100)
    )
  );
  const phases = phasesSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<GoalPhase, 'id'>) }))
    .sort((a, b) => a.order - b.order);

  const currentIdx = phases.findIndex((p) => p.id === params.currentPhaseId);
  if (currentIdx === -1) return { advancedToLabel: null, goalCompleted: false };

  const completedCount = phases.filter(
    (p, idx) => idx === currentIdx || p.status === 'completed'
  ).length;

  params.batch.update(doc(db, 'goals', params.goalId, 'phases', params.currentPhaseId), {
    status: 'completed',
    updatedAt: serverTimestamp(),
  });

  const nextPhase = phases.find((p, idx) => idx > currentIdx && p.status === 'locked');
  if (!nextPhase) {
    params.batch.update(doc(db, 'goals', params.goalId), {
      status: 'completed',
      completedPhases: Math.min(goal.totalPhases, completedCount),
      currentPhaseLabel: 'All phases complete',
      updatedAt: serverTimestamp(),
    });
    return { advancedToLabel: null, goalCompleted: true };
  }

  let nextEmployee: Employee | null = null;
  if (goal.autoAssignMode === 'same_member') {
    nextEmployee =
      params.employees.find((e) => e.id === params.currentAssigneeId) ??
      params.employees.find((e) => e.id === nextPhase.assignedEmployeeId) ??
      null;
  } else {
    if (nextPhase.assignedEmployeeId) {
      nextEmployee = params.employees.find((e) => e.id === nextPhase.assignedEmployeeId) ?? null;
    }
    if (!nextEmployee) {
      const deptMembers = params.employees.filter(
        (e) =>
          e.active &&
          (nextPhase.departmentId
            ? e.departmentId === nextPhase.departmentId
            : goal.departmentId
              ? e.departmentId === goal.departmentId
              : true)
      );
      if (deptMembers.length > 0) {
        const prevIdx = deptMembers.findIndex((e) => e.id === params.currentAssigneeId);
        nextEmployee = deptMembers[(prevIdx + 1) % deptMembers.length];
      }
    }
  }

  const nextTicketId = generateId('tkt');
  const nextToken = generateToken();
  const nextCode = generateTicketCode();
  const nextDeadline = addDaysIso(nextPhase.deadlineDays || 2);
  const nextDept = nextPhase.departmentId || goal.departmentId || nextEmployee?.departmentId || '';

  params.batch.update(doc(db, 'goals', params.goalId, 'phases', nextPhase.id), {
    status: 'not_started',
    ticketId: nextTicketId,
    assignedEmployeeId: clip(nextEmployee?.id ?? params.currentAssigneeId, MAX_LEN.ID),
    assignedEmployeeName: clip(nextEmployee?.name ?? params.currentAssigneeName, MAX_LEN.NAME),
    assignedUid: clip(nextEmployee?.linkedUid ?? params.currentAssigneeUid, MAX_LEN.ID),
    updatedAt: serverTimestamp(),
  });

  params.batch.update(doc(db, 'goals', params.goalId), {
    status: 'active',
    completedPhases: Math.min(goal.totalPhases, completedCount),
    currentPhaseLabel: nextPhase.code,
    updatedAt: serverTimestamp(),
  });

  params.batch.set(doc(db, 'tickets', nextTicketId), {
    orgId: ORG_ID,
    code: nextCode,
    title: clip(`${goal.title} — ${nextPhase.code} ${nextPhase.title}`, MAX_LEN.TITLE),
    instructions: clip(nextPhase.instructions || goal.objective, MAX_LEN.INSTRUCTIONS),
    status: 'not_started',
    priority: 'high',
    departmentId: clip(nextDept, MAX_LEN.ID),
    assigneeId: clip(nextEmployee?.id ?? params.currentAssigneeId, MAX_LEN.ID),
    assigneeName: clip(nextEmployee?.name ?? params.currentAssigneeName, MAX_LEN.NAME),
    assigneeUid: clip(nextEmployee?.linkedUid ?? params.currentAssigneeUid, MAX_LEN.ID),
    deadline: nextDeadline,
    goalId: params.goalId,
    phaseId: nextPhase.id,
    phaseLabel: nextPhase.code,
    confirmToken: nextToken,
    receivedConfirmedAt: '',
    trackingStartedAt: '',
    workSubmittedAt: '',
    completedAt: '',
    elapsedSeconds: 0,
    reviewNote: '',
    proofUrl: '',
    completionNote: '',
    createdBy: params.actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  params.batch.set(doc(db, 'confirmTokens', nextToken), {
    orgId: ORG_ID,
    ticketId: nextTicketId,
    assigneeUid: clip(nextEmployee?.linkedUid ?? params.currentAssigneeUid, MAX_LEN.ID),
    createdBy: params.actorUid,
    createdAt: serverTimestamp(),
  });

  appendActivityInBatch(params.batch, {
    ticketId: nextTicketId,
    action: 'phase_advanced',
    actorUid: params.actorUid,
    actorName: params.actorName,
    detail: `Auto-assigned Phase ${nextPhase.code} to ${nextEmployee?.name ?? params.currentAssigneeName}.`,
  });

  let launchedDispatch: LaunchedDispatchMeta | null = null;
  if (nextEmployee) {
    const contact = params.employeeContacts[nextEmployee.id];
    const nextTitle = clip(`${goal.title} — ${nextPhase.code} ${nextPhase.title}`, MAX_LEN.TITLE);
    const nextInstr = nextPhase.instructions || goal.objective;
    const { emailId, emailDoc, smsId, smsDoc } = buildReminderPayloads({
      actorUid: params.actorUid,
      ticketId: nextTicketId,
      ticketCode: nextCode,
      ticketTitle: nextTitle,
      instructions: nextInstr,
      deadline: nextDeadline,
      phaseLabel: nextPhase.code,
      confirmToken: nextToken,
      recipientId: nextEmployee.id,
      recipientName: nextEmployee.name,
      recipientUid: nextEmployee.linkedUid,
      gmail: contact?.gmail || '',
      smsNumber: contact?.smsNumber || '',
    });
    params.batch.set(doc(db, 'reminders', emailId), emailDoc);
    params.batch.set(doc(db, 'reminders', smsId), smsDoc);
    launchedDispatch = {
      ticketId: nextTicketId,
      ticketCode: nextCode,
      ticketTitle: nextTitle,
      instructions: nextInstr,
      deadline: nextDeadline,
      phaseLabel: nextPhase.code,
      confirmToken: nextToken,
      recipientName: nextEmployee.name,
      recipientEmail: contact?.gmail || '',
      recipientPhone: contact?.smsNumber || '',
    };
  }

  return { advancedToLabel: nextPhase.code, goalCompleted: false, launchedDispatch };
}

export async function confirmTicketStarted(
  ticket: Ticket,
  ticketReminders: Reminder[],
  actorUid: string,
  actorName: string
): Promise<void> {
  if (ticket.status !== 'not_started') return;
  const nowIso = new Date().toISOString();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tickets', ticket.id), {
      status: 'working',
      receivedConfirmedAt: ticket.receivedConfirmedAt || nowIso,
      trackingStartedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
    for (const r of ticketReminders) {
      if (r.deliveryStatus === 'sent') {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'started',
          startedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
    }
    if (ticket.goalId && ticket.phaseId) {
      batch.update(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId), {
        status: 'working',
        updatedAt: serverTimestamp(),
      });
    }
    appendActivityInBatch(batch, {
      ticketId: ticket.id,
      action: 'confirmed_start',
      actorUid,
      actorName,
      detail: 'Confirmed receipt and started live work tracking.',
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tickets/${ticket.id}`);
  }
}

export async function confirmTicketSubmittedForReview(params: {
  actorUid: string;
  actorName: string;
  isManager: boolean;
  ticket: Ticket;
  ticketReminders: Reminder[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  proofUrl?: string;
  completionNote?: string;
}): Promise<{
  advancedToLabel: string | null;
  goalCompleted: boolean;
  launchedDispatch: LaunchedDispatchMeta | null;
}> {
  const {
    actorUid,
    actorName,
    isManager,
    ticket,
    ticketReminders,
    employees,
    employeeContacts,
    proofUrl = '',
    completionNote = '',
  } = params;

  const trimmedProof = clip(proofUrl, MAX_LEN.URL);
  if (trimmedProof && !URL_REGEX.test(trimmedProof)) {
    throw new Error('Proof-of-work link must start with https:// or http://.');
  }
  const trimmedNote = clip(completionNote, MAX_LEN.COMPLETION_NOTE);

  if (ticket.status !== 'working' && ticket.status !== 'not_started') {
    return { advancedToLabel: null, goalCompleted: false, launchedDispatch: null };
  }

  const nowIso = new Date().toISOString();
  const startedMs = ticket.trackingStartedAt ? new Date(ticket.trackingStartedAt).getTime() : NaN;
  const addedSeconds = !Number.isNaN(startedMs)
    ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
    : 0;
  const totalSeconds = Math.max(0, Math.floor(ticket.elapsedSeconds || 0)) + addedSeconds;

  let advancedToLabel: string | null = null;
  let goalCompleted = false;
  let launchedDispatch: LaunchedDispatchMeta | null = null;

  try {
    const batch = writeBatch(db);
    const ticketUpdate: Record<string, unknown> = {
      status: 'review',
      workSubmittedAt: nowIso,
      elapsedSeconds: totalSeconds,
      proofUrl: trimmedProof,
      completionNote: trimmedNote,
      updatedAt: serverTimestamp(),
    };
    if (!ticket.receivedConfirmedAt) {
      ticketUpdate.receivedConfirmedAt = nowIso;
    }
    batch.update(doc(db, 'tickets', ticket.id), ticketUpdate);
    for (const r of ticketReminders) {
      if (r.deliveryStatus === 'sent' || r.deliveryStatus === 'started') {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'submitted',
          submittedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
    }
    appendActivityInBatch(batch, {
      ticketId: ticket.id,
      action: 'submitted_review',
      actorUid,
      actorName,
      detail: trimmedProof
        ? `Submitted for review with proof link${trimmedNote ? ' and note' : ''}.`
        : trimmedNote
          ? 'Submitted for review with completion note.'
          : 'Submitted work done and opened for review.',
    });

    if (ticket.goalId && ticket.phaseId) {
      batch.update(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId), {
        status: 'review',
        updatedAt: serverTimestamp(),
      });

      if (isManager) {
        const goalSnap = await getDoc(doc(db, 'goals', ticket.goalId));
        if (goalSnap.exists() && (goalSnap.data() as Goal).advanceOn === 'submit') {
          const adv = await advanceGoalToNextPhaseInBatch({
            batch,
            actorUid,
            actorName,
            goalId: ticket.goalId,
            currentPhaseId: ticket.phaseId,
            currentAssigneeId: ticket.assigneeId,
            currentAssigneeName: ticket.assigneeName,
            currentAssigneeUid: ticket.assigneeUid,
            employees,
            employeeContacts,
          });
          advancedToLabel = adv.advancedToLabel;
          goalCompleted = adv.goalCompleted;
          launchedDispatch = adv.launchedDispatch ?? null;
        }
      }
    }
    await batch.commit();
    return { advancedToLabel, goalCompleted, launchedDispatch };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tickets/${ticket.id}`);
  }
}

export async function managerReviewTicket(params: {
  actorUid: string;
  actorName: string;
  ticket: Ticket;
  ticketReminders: Reminder[];
  decision: 'approve' | 'revise' | 'cancel' | 'reopen';
  reviewNote: string;
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
}): Promise<{
  advancedToLabel: string | null;
  goalCompleted: boolean;
  launchedDispatch: LaunchedDispatchMeta | null;
}> {
  const { actorUid, actorName, ticket, ticketReminders, decision, reviewNote, employees, employeeContacts } = params;
  const nowIso = new Date().toISOString();
  let advancedToLabel: string | null = null;
  let goalCompleted = false;
  let launchedDispatch: LaunchedDispatchMeta | null = null;

  try {
    const batch = writeBatch(db);
    if (decision === 'approve') {
      batch.update(doc(db, 'tickets', ticket.id), {
        status: 'completed',
        completedAt: nowIso,
        reviewNote: clip(reviewNote, MAX_LEN.REVIEW_NOTE),
        updatedAt: serverTimestamp(),
      });
      for (const r of ticketReminders) {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
      }
      appendActivityInBatch(batch, {
        ticketId: ticket.id,
        action: 'approved',
        actorUid,
        actorName,
        detail: reviewNote ? clip(reviewNote, MAX_LEN.ACTIVITY_DETAIL) : 'Approved and marked Completed.',
      });
      if (ticket.goalId && ticket.phaseId) {
        const phaseSnap = await getDoc(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId));
        if (phaseSnap.exists() && (phaseSnap.data() as GoalPhase).status !== 'completed') {
          const adv = await advanceGoalToNextPhaseInBatch({
            batch,
            actorUid,
            actorName,
            goalId: ticket.goalId,
            currentPhaseId: ticket.phaseId,
            currentAssigneeId: ticket.assigneeId,
            currentAssigneeName: ticket.assigneeName,
            currentAssigneeUid: ticket.assigneeUid,
            employees,
            employeeContacts,
          });
          advancedToLabel = adv.advancedToLabel;
          goalCompleted = adv.goalCompleted;
          launchedDispatch = adv.launchedDispatch ?? null;
        }
      }
    } else if (decision === 'revise') {
      batch.update(doc(db, 'tickets', ticket.id), {
        status: 'working',
        trackingStartedAt: nowIso,
        reviewNote: clip(reviewNote, MAX_LEN.REVIEW_NOTE),
        updatedAt: serverTimestamp(),
      });
      for (const r of ticketReminders) {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'started',
          updatedAt: serverTimestamp(),
        });
      }
      if (ticket.goalId && ticket.phaseId) {
        batch.update(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId), {
          status: 'working',
          updatedAt: serverTimestamp(),
        });
      }
      appendActivityInBatch(batch, {
        ticketId: ticket.id,
        action: 'revised',
        actorUid,
        actorName,
        detail: reviewNote ? clip(reviewNote, MAX_LEN.ACTIVITY_DETAIL) : 'Requested revisions.',
      });
    } else if (decision === 'cancel') {
      batch.update(doc(db, 'tickets', ticket.id), {
        status: 'cancelled',
        reviewNote: clip(reviewNote, MAX_LEN.REVIEW_NOTE),
        updatedAt: serverTimestamp(),
      });
      for (const r of ticketReminders) {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'cancelled',
          updatedAt: serverTimestamp(),
        });
      }
      if (ticket.goalId && ticket.phaseId) {
        batch.update(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId), {
          status: 'cancelled',
          updatedAt: serverTimestamp(),
        });
      }
      appendActivityInBatch(batch, {
        ticketId: ticket.id,
        action: 'cancelled',
        actorUid,
        actorName,
        detail: reviewNote ? clip(reviewNote, MAX_LEN.ACTIVITY_DETAIL) : 'Ticket cancelled.',
      });
    } else if (decision === 'reopen') {
      batch.update(doc(db, 'tickets', ticket.id), {
        status: 'not_started',
        reviewNote: clip(reviewNote, MAX_LEN.REVIEW_NOTE),
        updatedAt: serverTimestamp(),
      });
      for (const r of ticketReminders) {
        batch.update(doc(db, 'reminders', r.id), {
          deliveryStatus: 'sent',
          updatedAt: serverTimestamp(),
        });
      }
      if (ticket.goalId && ticket.phaseId) {
        batch.update(doc(db, 'goals', ticket.goalId, 'phases', ticket.phaseId), {
          status: 'not_started',
          updatedAt: serverTimestamp(),
        });
      }
      appendActivityInBatch(batch, {
        ticketId: ticket.id,
        action: 'reopened',
        actorUid,
        actorName,
        detail: 'Ticket reopened to Not Started.',
      });
    }

    await batch.commit();
    return { advancedToLabel, goalCompleted, launchedDispatch };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tickets/${ticket.id}`);
  }
}

export async function lookupTicketByConfirmToken(
  token: string,
  viewer?: { isManager: boolean; uid: string; employeeId: string }
): Promise<{
  ticket: Ticket | null;
  reminders: Reminder[];
}> {
  const cleanToken = token.trim();
  if (!cleanToken) return { ticket: null, reminders: [] };
  try {
    const tokenSnap = await getDoc(doc(db, 'confirmTokens', cleanToken));
    if (!tokenSnap.exists()) return { ticket: null, reminders: [] };
    const { ticketId } = tokenSnap.data() as { ticketId: string };
    const ticketSnap = await getDoc(doc(db, 'tickets', ticketId));
    if (!ticketSnap.exists()) return { ticket: null, reminders: [] };
    const ticket = { id: ticketSnap.id, ...(ticketSnap.data() as Omit<Ticket, 'id'>) };

    let reminders: Reminder[] = [];
    try {
      const remQuery = viewer?.isManager
        ? query(
            collection(db, 'reminders'),
            where('orgId', '==', ORG_ID),
            where('ticketId', '==', ticketId),
            limit(20)
          )
        : viewer?.employeeId
          ? query(
              collection(db, 'reminders'),
              where('orgId', '==', ORG_ID),
              where('recipientId', '==', viewer.employeeId),
              limit(50)
            )
          : viewer?.uid
            ? query(
                collection(db, 'reminders'),
                where('orgId', '==', ORG_ID),
                where('recipientUid', '==', viewer.uid),
                limit(50)
              )
            : null;
      if (remQuery) {
        const rSnap = await getDocs(remQuery);
        reminders = rSnap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Reminder, 'id'>) }))
          .filter((r) => r.ticketId === ticketId);
      }
    } catch {
      // Never block ticket confirmation if reminder log query fails
      reminders = [];
    }

    return { ticket, reminders };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `confirmTokens/${cleanToken}`);
  }
}

// ------------------------------------------------------------
// Goals, Phased Auto-Assignment & Reusable Goal Templates
// ------------------------------------------------------------
export async function createGoalWithPhases(params: {
  actorUid: string;
  actorName: string;
  title: string;
  objective: string;
  departmentId: string;
  autoAssignMode: AutoAssignMode;
  advanceOn: AdvanceOnMode;
  launchNow: boolean;
  phases: Array<{
    code: string;
    title: string;
    instructions: string;
    departmentId: string;
    assignedEmployeeId: string;
    deadlineDays: number;
  }>;
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
}): Promise<{ goalId: string; launchedDispatch: LaunchedDispatchMeta | null }> {
  const title = clip(params.title, MAX_LEN.TITLE);
  if (!title) throw new Error('Goal title is required.');
  if (params.phases.length === 0) throw new Error('Add at least one phase to this goal.');

  const goalId = generateId('goal');
  const firstPhase = params.phases[0];
  let launchedDispatch: LaunchedDispatchMeta | null = null;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'goals', goalId), {
      orgId: ORG_ID,
      title,
      objective: clip(params.objective, MAX_LEN.OBJECTIVE),
      departmentId: clip(params.departmentId, MAX_LEN.ID),
      autoAssignMode: params.autoAssignMode,
      advanceOn: params.advanceOn,
      status: params.launchNow ? 'active' : 'draft',
      totalPhases: params.phases.length,
      completedPhases: 0,
      currentPhaseLabel: params.launchNow ? clip(firstPhase.code, 40) : 'Draft',
      createdBy: params.actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    params.phases.forEach((p, idx) => {
      const phaseId = generateId('ph');
      const emp = params.employees.find((e) => e.id === p.assignedEmployeeId) ?? null;
      const isFirstActive = params.launchNow && idx === 0;
      const ticketId = isFirstActive ? generateId('tkt') : '';

      batch.set(doc(db, 'goals', goalId, 'phases', phaseId), {
        orgId: ORG_ID,
        goalId,
        order: idx + 1,
        code: clip(p.code || `1.${idx + 1}`, MAX_LEN.PHASE_CODE),
        title: clip(p.title || `Phase ${idx + 1}`, MAX_LEN.TITLE),
        instructions: clip(p.instructions, MAX_LEN.PHASE_INSTRUCTIONS),
        departmentId: clip(p.departmentId || params.departmentId, MAX_LEN.ID),
        assignedEmployeeId: clip(emp?.id ?? '', MAX_LEN.ID),
        assignedEmployeeName: clip(emp?.name ?? 'Unassigned', MAX_LEN.NAME),
        assignedUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
        deadlineDays: Math.min(365, Math.max(1, Math.round(p.deadlineDays || 2))),
        status: isFirstActive ? 'not_started' : 'locked',
        ticketId,
        createdBy: params.actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (isFirstActive) {
        const confirmToken = generateToken();
        const code = generateTicketCode();
        const deadline = addDaysIso(p.deadlineDays || 2);
        const tTitle = clip(`${title} — ${p.code} ${p.title}`, MAX_LEN.TITLE);
        const tInstructions = clip(p.instructions || params.objective, MAX_LEN.INSTRUCTIONS);

        batch.set(doc(db, 'tickets', ticketId), {
          orgId: ORG_ID,
          code,
          title: tTitle,
          instructions: tInstructions,
          status: 'not_started',
          priority: 'high',
          departmentId: clip(p.departmentId || params.departmentId, MAX_LEN.ID),
          assigneeId: clip(emp?.id ?? '', MAX_LEN.ID),
          assigneeName: clip(emp?.name ?? 'Unassigned', MAX_LEN.NAME),
          assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
          deadline,
          goalId,
          phaseId,
          phaseLabel: clip(p.code || '1.1', 40),
          confirmToken,
          receivedConfirmedAt: '',
          trackingStartedAt: '',
          workSubmittedAt: '',
          completedAt: '',
          elapsedSeconds: 0,
          reviewNote: '',
          proofUrl: '',
          completionNote: '',
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        batch.set(doc(db, 'confirmTokens', confirmToken), {
          orgId: ORG_ID,
          ticketId,
          assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
        });

        appendActivityInBatch(batch, {
          ticketId,
          action: 'created',
          actorUid: params.actorUid,
          actorName: params.actorName,
          detail: `Launched from goal "${title}" (Phase ${p.code || '1.1'}).`,
        });

        if (emp) {
          const contact = params.employeeContacts[emp.id];
          const { emailId, emailDoc, smsId, smsDoc } = buildReminderPayloads({
            actorUid: params.actorUid,
            ticketId,
            ticketCode: code,
            ticketTitle: tTitle,
            instructions: tInstructions,
            deadline,
            phaseLabel: p.code || '1.1',
            confirmToken,
            recipientId: emp.id,
            recipientName: emp.name,
            recipientUid: emp.linkedUid,
            gmail: contact?.gmail || '',
            smsNumber: contact?.smsNumber || '',
          });
          batch.set(doc(db, 'reminders', emailId), emailDoc);
          batch.set(doc(db, 'reminders', smsId), smsDoc);
          launchedDispatch = {
            ticketId,
            ticketCode: code,
            ticketTitle: tTitle,
            instructions: tInstructions,
            deadline,
            phaseLabel: p.code || '1.1',
            confirmToken,
            recipientName: emp.name,
            recipientEmail: contact?.gmail || '',
            recipientPhone: contact?.smsNumber || '',
          };
        }
      }
    });

    await batch.commit();
    return { goalId, launchedDispatch };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `goals/${goalId}`);
  }
}

export async function launchDraftGoal(params: {
  actorUid: string;
  actorName: string;
  goal: Goal;
  firstPhase: GoalPhase;
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
}): Promise<LaunchedDispatchMeta | null> {
  const { actorUid, actorName, goal, firstPhase, employees, employeeContacts } = params;
  const emp = employees.find((e) => e.id === firstPhase.assignedEmployeeId) ?? null;
  const ticketId = generateId('tkt');
  const confirmToken = generateToken();
  const code = generateTicketCode();
  const deadline = addDaysIso(firstPhase.deadlineDays || 2);
  const tTitle = clip(`${goal.title} — ${firstPhase.code} ${firstPhase.title}`, MAX_LEN.TITLE);
  const tInstructions = clip(firstPhase.instructions || goal.objective, MAX_LEN.INSTRUCTIONS);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'goals', goal.id), {
      status: 'active',
      currentPhaseLabel: firstPhase.code,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'goals', goal.id, 'phases', firstPhase.id), {
      status: 'not_started',
      ticketId,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'tickets', ticketId), {
      orgId: ORG_ID,
      code,
      title: tTitle,
      instructions: tInstructions,
      status: 'not_started',
      priority: 'high',
      departmentId: clip(firstPhase.departmentId || goal.departmentId, MAX_LEN.ID),
      assigneeId: clip(emp?.id ?? '', MAX_LEN.ID),
      assigneeName: clip(emp?.name ?? 'Unassigned', MAX_LEN.NAME),
      assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
      deadline,
      goalId: goal.id,
      phaseId: firstPhase.id,
      phaseLabel: firstPhase.code,
      confirmToken,
      receivedConfirmedAt: '',
      trackingStartedAt: '',
      workSubmittedAt: '',
      completedAt: '',
      elapsedSeconds: 0,
      reviewNote: '',
      proofUrl: '',
      completionNote: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'confirmTokens', confirmToken), {
      orgId: ORG_ID,
      ticketId,
      assigneeUid: clip(emp?.linkedUid ?? '', MAX_LEN.ID),
      createdBy: actorUid,
      createdAt: serverTimestamp(),
    });
    appendActivityInBatch(batch, {
      ticketId,
      action: 'created',
      actorUid,
      actorName,
      detail: `Launched Phase ${firstPhase.code} of goal "${goal.title}".`,
    });
    let launchedDispatch: LaunchedDispatchMeta | null = null;
    if (emp) {
      const contact = employeeContacts[emp.id];
      const { emailId, emailDoc, smsId, smsDoc } = buildReminderPayloads({
        actorUid,
        ticketId,
        ticketCode: code,
        ticketTitle: tTitle,
        instructions: tInstructions,
        deadline,
        phaseLabel: firstPhase.code,
        confirmToken,
        recipientId: emp.id,
        recipientName: emp.name,
        recipientUid: emp.linkedUid,
        gmail: contact?.gmail || '',
        smsNumber: contact?.smsNumber || '',
      });
      batch.set(doc(db, 'reminders', emailId), emailDoc);
      batch.set(doc(db, 'reminders', smsId), smsDoc);
      launchedDispatch = {
        ticketId,
        ticketCode: code,
        ticketTitle: tTitle,
        instructions: tInstructions,
        deadline,
        phaseLabel: firstPhase.code,
        confirmToken,
        recipientName: emp.name,
        recipientEmail: contact?.gmail || '',
        recipientPhone: contact?.smsNumber || '',
      };
    }
    await batch.commit();
    return launchedDispatch;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `goals/${goal.id}`);
  }
}

export async function deleteGoal(goalId: string, phaseIds: string[]): Promise<void> {
  try {
    const batch = writeBatch(db);
    phaseIds.forEach((pid) => batch.delete(doc(db, 'goals', goalId, 'phases', pid)));
    batch.delete(doc(db, 'goals', goalId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `goals/${goalId}`);
  }
}

export async function manualAdvancePhase(params: {
  actorUid: string;
  actorName: string;
  goalId: string;
  phase: GoalPhase;
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
}): Promise<{ advancedToLabel: string | null; goalCompleted: boolean; launchedDispatch?: LaunchedDispatchMeta | null }> {
  try {
    const batch = writeBatch(db);
    const res = await advanceGoalToNextPhaseInBatch({
      batch,
      actorUid: params.actorUid,
      actorName: params.actorName,
      goalId: params.goalId,
      currentPhaseId: params.phase.id,
      currentAssigneeId: params.phase.assignedEmployeeId,
      currentAssigneeName: params.phase.assignedEmployeeName,
      currentAssigneeUid: params.phase.assignedUid,
      employees: params.employees,
      employeeContacts: params.employeeContacts,
    });
    await batch.commit();
    return res;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `goals/${params.goalId}`);
  }
}

export async function loadGoalTemplates(): Promise<GoalTemplate[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'goalTemplates'), where('orgId', '==', ORG_ID), limit(30))
    );
    return snap.docs.map(
      (d) => ({ id: d.id, ...(d.data() as Omit<GoalTemplate, 'id'>) })
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'goalTemplates');
  }
}

export async function saveGoalTemplate(
  actorUid: string,
  input: {
    name: string;
    description: string;
    autoAssignMode: AutoAssignMode;
    advanceOn: AdvanceOnMode;
    phases: GoalTemplatePhase[];
  }
): Promise<string> {
  const name = clip(input.name, MAX_LEN.TEMPLATE_NAME);
  if (!name) throw new Error('Template name is required.');
  const cleanPhases = input.phases.slice(0, 20).map((p, i) => ({
    code: clip(p.code || `1.${i + 1}`, MAX_LEN.PHASE_CODE),
    title: clip(p.title || `Phase ${i + 1}`, MAX_LEN.TITLE),
    instructions: clip(p.instructions, MAX_LEN.PHASE_INSTRUCTIONS),
    deadlineDays: Math.min(365, Math.max(1, Math.round(p.deadlineDays || 2))),
  }));
  if (cleanPhases.length === 0) throw new Error('At least one phase is required.');

  const id = generateId('tpl');
  try {
    await setDoc(doc(db, 'goalTemplates', id), {
      orgId: ORG_ID,
      name,
      description: clip(input.description, MAX_LEN.TEMPLATE_DESC),
      autoAssignMode: input.autoAssignMode,
      advanceOn: input.advanceOn,
      phases: cleanPhases,
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `goalTemplates/${id}`);
  }
}

export async function deleteGoalTemplate(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'goalTemplates', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `goalTemplates/${id}`);
  }
}

// ------------------------------------------------------------
// Announcements & Resources
// ------------------------------------------------------------
export async function saveAnnouncement(
  actorUid: string,
  authorName: string,
  input: {
    id?: string;
    title: string;
    body: string;
    departmentId: string;
    priority: AnnouncementPriority;
    pinned: boolean;
    requireAck?: boolean;
  }
): Promise<string> {
  const title = clip(input.title, MAX_LEN.TITLE);
  const body = clip(input.body, MAX_LEN.ANNOUNCEMENT_BODY);
  if (!title || !body) throw new Error('Title and message are required.');

  const id = input.id || generateId('ann');
  try {
    if (input.id) {
      await updateDoc(doc(db, 'announcements', id), {
        title,
        body,
        departmentId: clip(input.departmentId || 'all', MAX_LEN.ID),
        priority: input.priority,
        pinned: Boolean(input.pinned),
        requireAck: Boolean(input.requireAck),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'announcements', id), {
        orgId: ORG_ID,
        title,
        body,
        departmentId: clip(input.departmentId || 'all', MAX_LEN.ID),
        priority: input.priority,
        pinned: Boolean(input.pinned),
        requireAck: Boolean(input.requireAck),
        broadcastedAt: '',
        broadcastSummary: '',
        authorName: clip(authorName || 'Manager', MAX_LEN.NAME),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return id;
  } catch (error) {
    handleFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `announcements/${id}`
    );
  }
}

export async function recordAnnouncementBroadcast(
  announcementId: string,
  summary: string
): Promise<void> {
  try {
    await updateDoc(doc(db, 'announcements', announcementId), {
      broadcastedAt: new Date().toISOString(),
      broadcastSummary: clip(summary, MAX_LEN.BROADCAST_SUMMARY),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `announcements/${announcementId}`);
  }
}

export async function acknowledgeAnnouncement(params: {
  announcementId: string;
  uid: string;
  displayName: string;
  employeeId: string;
}): Promise<void> {
  try {
    await setDoc(doc(db, 'announcements', params.announcementId, 'acks', params.uid), {
      orgId: ORG_ID,
      announcementId: params.announcementId,
      uid: params.uid,
      displayName: clip(params.displayName || 'Team Member', MAX_LEN.NAME),
      employeeId: clip(params.employeeId, MAX_LEN.ID),
      acknowledgedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `announcements/${params.announcementId}/acks/${params.uid}`
    );
  }
}

export async function deleteAnnouncement(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'announcements', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `announcements/${id}`);
  }
}

export async function saveResource(
  actorUid: string,
  input: {
    id?: string;
    title: string;
    description: string;
    url: string;
    category: ResourceCategory;
    departmentId: string;
  }
): Promise<string> {
  const title = clip(input.title, MAX_LEN.TITLE);
  const url = clip(input.url, MAX_LEN.URL);
  if (!title) throw new Error('Resource title is required.');
  if (!URL_REGEX.test(url)) throw new Error('URL must start with https:// or http://.');

  const id = input.id || generateId('res');
  try {
    if (input.id) {
      await updateDoc(doc(db, 'resources', id), {
        title,
        description: clip(input.description, MAX_LEN.RESOURCE_DESC),
        url,
        category: input.category,
        departmentId: clip(input.departmentId || 'all', MAX_LEN.ID),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'resources', id), {
        orgId: ORG_ID,
        title,
        description: clip(input.description, MAX_LEN.RESOURCE_DESC),
        url,
        category: input.category,
        departmentId: clip(input.departmentId || 'all', MAX_LEN.ID),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return id;
  } catch (error) {
    handleFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      `resources/${id}`
    );
  }
}

export async function deleteResource(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'resources', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `resources/${id}`);
  }
}

// ------------------------------------------------------------
// One-time Optional Sample Workspace Loader (Explicit User Action Only)
// ------------------------------------------------------------
export async function checkAlreadySeeded(): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'meta', 'seed'));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function loadSampleWorkspace(actorUid: string, authorName: string): Promise<void> {
  const already = await checkAlreadySeeded();
  if (already) return;

  const deptEngId = 'dept_engineering';
  const deptOpsId = 'dept_operations';
  const deptDesId = 'dept_design';

  const emp1Id = 'emp_maya';
  const emp2Id = 'emp_daniel';
  const emp3Id = 'emp_sofia';

  try {
    const batch = writeBatch(db);

    batch.set(doc(db, 'departments', deptEngId), {
      orgId: ORG_ID,
      name: 'Engineering',
      description: 'Core product builds, APIs, QA, and deployment workflows.',
      leadEmployeeId: emp2Id,
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'departments', deptDesId), {
      orgId: ORG_ID,
      name: 'Design',
      description: 'UX research, interface specs, and QA polish reviews.',
      leadEmployeeId: emp1Id,
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'departments', deptOpsId), {
      orgId: ORG_ID,
      name: 'Operations',
      description: 'Client onboarding, documentation, and SLA monitoring.',
      leadEmployeeId: emp3Id,
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const sampleEmps = [
      { id: emp1Id, name: 'Maya Chen', role: 'staff' as UserRole, dept: deptDesId, title: 'Product Designer', gmail: 'maya.chen@company-demo.com', sms: '+1 555-0142' },
      { id: emp2Id, name: 'Daniel Brooks', role: 'staff' as UserRole, dept: deptEngId, title: 'Frontend Engineer', gmail: 'daniel.brooks@company-demo.com', sms: '+1 555-0198' },
      { id: emp3Id, name: 'Sofia Alvarez', role: 'staff' as UserRole, dept: deptOpsId, title: 'Operations Lead', gmail: 'sofia.alvarez@company-demo.com', sms: '+1 555-0175' },
    ];
    for (const e of sampleEmps) {
      batch.set(doc(db, 'employees', e.id), {
        orgId: ORG_ID,
        name: e.name,
        role: e.role,
        departmentId: e.dept,
        jobTitle: e.title,
        active: true,
        linkedUid: '',
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'employees', e.id, 'private', 'contact'), {
        gmail: e.gmail,
        smsNumber: e.sms,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'invites', emailToKey(e.gmail)), {
        orgId: ORG_ID,
        employeeId: e.id,
        departmentId: e.dept,
        role: e.role,
        jobTitle: e.title,
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const goalId = 'goal_app_rollout';
    const p1Id = 'ph_1_1';
    const t1Id = 'tkt_ph_1_1';
    const tok1 = 'cf_demo_phase11_a1';

    batch.set(doc(db, 'goals', goalId), {
      orgId: ORG_ID,
      title: 'Build Customer Portal v1',
      objective: 'Deliver phases 1.1 through 1.5 with automatic handoffs as each milestone is confirmed done.',
      departmentId: deptEngId,
      autoAssignMode: 'handoff',
      advanceOn: 'submit',
      status: 'active',
      totalPhases: 5,
      completedPhases: 0,
      currentPhaseLabel: '1.1',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const phaseDefs = [
      { id: p1Id, order: 1, code: '1.1', title: 'Requirements & Wireframes', instructions: 'Finalize scope document and low-fidelity flows for all customer views.', dept: deptDesId, emp: sampleEmps[0], days: 2, status: 'not_started', ticketId: t1Id },
      { id: 'ph_1_2', order: 2, code: '1.2', title: 'Design System & Screens', instructions: 'Create component specs and high-contrast desktop screens.', dept: deptDesId, emp: sampleEmps[0], days: 3, status: 'locked', ticketId: '' },
      { id: 'ph_1_3', order: 3, code: '1.3', title: 'Core App Implementation', instructions: 'Build responsive views, forms, and live state updates.', dept: deptEngId, emp: sampleEmps[1], days: 4, status: 'locked', ticketId: '' },
      { id: 'ph_1_4', order: 4, code: '1.4', title: 'QA & Security Audit', instructions: 'Verify RBAC access checks, edge states, and reminder delivery links.', dept: deptEngId, emp: sampleEmps[1], days: 2, status: 'locked', ticketId: '' },
      { id: 'ph_1_5', order: 5, code: '1.5', title: 'Team Rollout & Docs', instructions: 'Publish onboarding guide and announce release to all departments.', dept: deptOpsId, emp: sampleEmps[2], days: 2, status: 'locked', ticketId: '' },
    ];

    for (const p of phaseDefs) {
      batch.set(doc(db, 'goals', goalId, 'phases', p.id), {
        orgId: ORG_ID,
        goalId,
        order: p.order,
        code: p.code,
        title: p.title,
        instructions: p.instructions,
        departmentId: p.dept,
        assignedEmployeeId: p.emp.id,
        assignedEmployeeName: p.emp.name,
        assignedUid: '',
        deadlineDays: p.days,
        status: p.status,
        ticketId: p.ticketId,
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'goalTemplates', 'tpl_app_rollout'), {
      orgId: ORG_ID,
      name: 'Standard App Build (1.1–1.5)',
      description: 'Five-stage product delivery pipeline from discovery to launch handoff.',
      autoAssignMode: 'handoff',
      advanceOn: 'submit',
      phases: phaseDefs.map((p) => ({
        code: p.code,
        title: p.title,
        instructions: p.instructions,
        deadlineDays: p.days,
      })),
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const due1 = addDaysIso(2);
    batch.set(doc(db, 'tickets', t1Id), {
      orgId: ORG_ID,
      code: 'TK-101',
      title: 'Build Customer Portal v1 — 1.1 Requirements & Wireframes',
      instructions: phaseDefs[0].instructions,
      status: 'not_started',
      priority: 'high',
      departmentId: deptDesId,
      assigneeId: emp1Id,
      assigneeName: 'Maya Chen',
      assigneeUid: '',
      deadline: due1,
      goalId,
      phaseId: p1Id,
      phaseLabel: '1.1',
      confirmToken: tok1,
      receivedConfirmedAt: '',
      trackingStartedAt: '',
      workSubmittedAt: '',
      completedAt: '',
      elapsedSeconds: 0,
      reviewNote: '',
      proofUrl: '',
      completionNote: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'confirmTokens', tok1), {
      orgId: ORG_ID,
      ticketId: t1Id,
      assigneeUid: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
    });
    appendActivityInBatch(batch, {
      ticketId: t1Id,
      action: 'created',
      actorUid,
      actorName: authorName,
      detail: 'Sample Phase 1.1 ticket assigned to Maya Chen.',
    });
    const rem1 = buildReminderPayloads({
      actorUid,
      ticketId: t1Id,
      ticketCode: 'TK-101',
      ticketTitle: 'Build Customer Portal v1 — 1.1 Requirements & Wireframes',
      instructions: phaseDefs[0].instructions,
      deadline: due1,
      phaseLabel: '1.1',
      confirmToken: tok1,
      recipientId: emp1Id,
      recipientName: 'Maya Chen',
      recipientUid: '',
      gmail: sampleEmps[0].gmail,
      smsNumber: sampleEmps[0].sms,
    });
    batch.set(doc(db, 'reminders', rem1.emailId), rem1.emailDoc);
    batch.set(doc(db, 'reminders', rem1.smsId), rem1.smsDoc);

    const t2Id = 'tkt_billing_check';
    const tok2 = 'cf_demo_work_b2';
    const startIso = new Date(Date.now() - 42 * 60 * 1000).toISOString();
    const due2 = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    batch.set(doc(db, 'tickets', t2Id), {
      orgId: ORG_ID,
      code: 'TK-102',
      title: 'Verify Q4 Vendor Renewal Deadlines',
      instructions: 'Audit active SaaS contracts and flag renewals due within 30 days.',
      status: 'working',
      priority: 'medium',
      departmentId: deptOpsId,
      assigneeId: emp3Id,
      assigneeName: 'Sofia Alvarez',
      assigneeUid: '',
      deadline: due2,
      goalId: '',
      phaseId: '',
      phaseLabel: '',
      confirmToken: tok2,
      receivedConfirmedAt: startIso,
      trackingStartedAt: startIso,
      workSubmittedAt: '',
      completedAt: '',
      elapsedSeconds: 0,
      reviewNote: '',
      proofUrl: '',
      completionNote: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'confirmTokens', tok2), {
      orgId: ORG_ID,
      ticketId: t2Id,
      assigneeUid: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
    });
    appendActivityInBatch(batch, {
      ticketId: t2Id,
      action: 'confirmed_start',
      actorUid,
      actorName: 'Sofia Alvarez',
      detail: 'Started vendor renewal audit.',
    });

    const t3Id = 'tkt_nav_fix';
    const tok3 = 'cf_demo_rev_c3';
    const subIso = new Date(Date.now() - 18 * 60 * 1000).toISOString();
    batch.set(doc(db, 'tickets', t3Id), {
      orgId: ORG_ID,
      code: 'TK-103',
      title: 'Update Onboarding Checklist Copy',
      instructions: 'Revise step 3 instructions for new remote hires and attach latest template link.',
      status: 'review',
      priority: 'medium',
      departmentId: deptEngId,
      assigneeId: emp2Id,
      assigneeName: 'Daniel Brooks',
      assigneeUid: '',
      deadline: addDaysIso(3),
      goalId: '',
      phaseId: '',
      phaseLabel: '',
      confirmToken: tok3,
      receivedConfirmedAt: startIso,
      trackingStartedAt: startIso,
      workSubmittedAt: subIso,
      completedAt: '',
      elapsedSeconds: 1840,
      reviewNote: '',
      proofUrl: 'https://docs.google.com',
      completionNote: 'Updated step 3 wording and verified all links.',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'confirmTokens', tok3), {
      orgId: ORG_ID,
      ticketId: t3Id,
      assigneeUid: '',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
    });
    appendActivityInBatch(batch, {
      ticketId: t3Id,
      action: 'submitted_review',
      actorUid,
      actorName: 'Daniel Brooks',
      detail: 'Submitted for review with proof link and completion note.',
    });

    batch.set(doc(db, 'announcements', 'ann_welcome'), {
      orgId: ORG_ID,
      title: 'New Two-Step Confirmation Reminder Workflow',
      body: 'Every assigned ticket now sends both a Gmail and SMS reminder with two action buttons. Tap "Confirm Received & Start Work" when beginning so live tracking starts automatically, then tap "Confirm Work Done & Open for Review" with your proof-of-work link once finished.',
      departmentId: 'all',
      priority: 'important',
      pinned: true,
      authorName: clip(authorName || 'Operations Manager', MAX_LEN.NAME),
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'resources', 'res_sop'), {
      orgId: ORG_ID,
      title: 'Ticket Handling SOP & SLA Guide',
      description: 'Response-time expectations for urgent, high, and routine tickets across departments.',
      url: 'https://support.google.com/workspace',
      category: 'policy',
      departmentId: 'all',
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'resources', 'res_qa'), {
      orgId: ORG_ID,
      title: 'Phase Handoff QA Checklist',
      description: 'Pre-review checklist to verify before submitting phase work for manager approval.',
      url: 'https://docs.google.com',
      category: 'template',
      departmentId: deptEngId,
      createdBy: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'meta', 'seed'), {
      seeded: true,
      seededBy: actorUid,
      seededAt: serverTimestamp(),
    });

    batch.set(doc(db, 'meta', 'reminderRules'), {
      unconfirmedAfterHours: 4,
      dueSoonBeforeHours: 24,
      updatedBy: actorUid,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'meta/seed');
  }
}

export type { Announcement, ResourceItem };
