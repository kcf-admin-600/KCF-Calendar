import { initializeApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updateProfile
} from 'firebase/auth';
import { 
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection, 
  onSnapshot, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  doc, 
  query, 
  where,
  orderBy,
  serverTimestamp,
  Timestamp,
  setDoc,
  getDocFromServer,
  getDocs
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firestore with local persistent caching for instant loading, falling back if storage is restricted
export const db = (() => {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      })
    }, firebaseConfig.firestoreDatabaseId);
  } catch (err) {
    console.warn('Falling back to default Firestore instance:', err);
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
})();

export const auth = getAuth(app);

// Test Connection constraints
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
testConnection();

// Error Handling Infrastructure
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Convert user-friendly UI fields to the strict backend fields required by the spec
function mapUiToDbFields(data: any): any {
  const { date, startTime, endTime, notes, visibility, title, published, isPrivate, ...rest } = data;

  const notesVal = notes || '';
  const isAllDay = !startTime;
  const eventIsPrivate = (visibility && String(visibility).trim().toLowerCase() === 'private') || published === false || isPrivate === true;
  const eventIsPublished = !eventIsPrivate;

  // Parse Date strings to Timestamp
  let computedStartDate = new Date();
  if (date) {
    const [y, m, d] = date.split('-').map(Number);
    computedStartDate = new Date(y, m - 1, d);
  }
  if (startTime) {
    const [hours, minutes] = startTime.split(':').map(Number);
    computedStartDate.setHours(hours, minutes, 0, 0);
  } else {
    computedStartDate.setHours(0, 0, 0, 0);
  }

  let computedEndDate = new Date(computedStartDate);
  if (endTime) {
    const [hours, minutes] = endTime.split(':').map(Number);
    computedEndDate.setHours(hours, minutes, 0, 0);
  } else {
    computedEndDate.setHours(23, 59, 59, 999);
  }

  return {
    ...rest,
    title: title || 'Untitled Event',
    description: notesVal,
    startDate: Timestamp.fromDate(computedStartDate),
    endDate: Timestamp.fromDate(computedEndDate),
    location: data.location || 'KCF Center',
    locationType: data.locationType || (data.location && (data.location.startsWith('http') || data.location.includes('zoom.us') || data.location.includes('meet.google')) ? 'online' : (!['Sanctuary', 'Fellowship Hall', 'Hospitality Room', 'South Classroom', 'North Classroom'].includes(data.location) ? 'custom' : 'onsite')),
    allDay: isAllDay,
    published: eventIsPublished,
    visibility: eventIsPrivate ? 'private' : 'public',
    isPrivate: eventIsPrivate,
    updatedAt: serverTimestamp(),
    updatedBy: auth.currentUser?.email || auth.currentUser?.uid || 'system',
    // Preserve UI helper fields in the document structure so the user's rendering works out-of-the-box
    date: date || '',
    startTime: startTime || null,
    endTime: endTime || null,
    notes: notesVal,
    coordinatorName: data.coordinatorName ? String(data.coordinatorName).trim() : null,
    coordinatorEmail: data.coordinatorEmail ? String(data.coordinatorEmail).trim() : null,
    coordinatorPhone: data.coordinatorPhone ? String(data.coordinatorPhone).trim() : null,
  };
}

// ── Reusable Functions required by Spec ──

/**
 * 1. Subscribe to published events
 */
export function subscribeToPublishedEvents(callback: (events: any[]) => void) {
  const eventsCol = collection(db, 'events');
  const q = query(eventsCol, where('published', '==', true));

  return onSnapshot(q, (snapshot) => {
    const events: any[] = [];
    snapshot.forEach((docSnap) => {
      const dbData = docSnap.data();
      const isPriv = (dbData.visibility && String(dbData.visibility).trim().toLowerCase() === 'private') || dbData.published === false || dbData.isPrivate === true;
      if (!isPriv) {
        events.push({
          id: docSnap.id,
          ...dbData,
          // Ensure UI date parses are robust
          date: dbData.date || (dbData.startDate ? (dbData.startDate as Timestamp).toDate().toISOString().substring(0, 10) : '')
        });
      }
    });
    // Sort chronologically client-side
    events.sort((a, b) => {
      const aTime = a.startDate?.seconds || 0;
      const bTime = b.startDate?.seconds || 0;
      if (aTime !== bTime) return aTime - bTime;
      return (a.date || '').localeCompare(b.date || '');
    });
    callback(events);
  }, (error) => {
    handleFirestoreError(error, OperationType.LIST, 'events');
  });
}

/**
 * 2. Subscribe to all events for admin (live listener)
 */
export function subscribeToAllEventsForAdmin(callback: (events: any[]) => void) {
  const eventsCol = collection(db, 'events');
  const q = query(eventsCol);

  return onSnapshot(q, (snapshot) => {
    const events: any[] = [];
    snapshot.forEach((docSnap) => {
      const dbData = docSnap.data();
      events.push({
        id: docSnap.id,
        ...dbData,
        date: dbData.date || (dbData.startDate ? (dbData.startDate as Timestamp).toDate().toISOString().substring(0, 10) : '')
      });
    });
    // Sort chronologically client-side
    events.sort((a, b) => {
      const aTime = a.startDate?.seconds || 0;
      const bTime = b.startDate?.seconds || 0;
      if (aTime !== bTime) return aTime - bTime;
      return (a.date || '').localeCompare(b.date || '');
    });
    callback(events);
  }, (error) => {
    handleFirestoreError(error, OperationType.LIST, 'events');
  });
}

/**
 * 3. Create a new event
 */
export async function createEvent(data: any) {
  const eventsCol = collection(db, 'events');
  const finalPayload = {
    ...mapUiToDbFields(data),
    createdAt: serverTimestamp(),
    createdBy: auth.currentUser?.email || auth.currentUser?.uid || 'system',
  };

  try {
    const docRef = await addDoc(eventsCol, finalPayload);
    return { id: docRef.id, ...finalPayload };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'events');
  }
}

/**
 * 4. Update an existing event
 */
export async function updateEvent(id: string, data: any) {
  const docRef = doc(db, 'events', id);
  const finalPayload = {
    ...mapUiToDbFields(data),
    updatedAt: serverTimestamp(),
    updatedBy: auth.currentUser?.email || auth.currentUser?.uid || 'system',
  };

  try {
    await updateDoc(docRef, finalPayload);
    return { id, ...finalPayload };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `events/${id}`);
  }
}

/**
 * 5. Delete an event
 */
export async function deleteEvent(id: string) {
  const docRef = doc(db, 'events', id);
  try {
    await deleteDoc(docRef);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `events/${id}`);
  }
}

// ── Role check and Admin user seeding helper ──

/**
 * Check if current user is an admin by looking up the "admins" collection.
 * When the bootsrapped admin (email: lucasfarmer2008@gmail.com) logs in,
 * we automatically register them as an admin in Firestore so the rule 'exists(/databases/$(database)/documents/admins/$(uid))' passes.
 * If another user logs in, check if they have a pending invite with their Google email,
 * and if so, auto-provision their admin document and mark the invite as used.
 */
export async function setupAdminProfileIfRequired(user: any) {
  if (!user) return false;
  
  const emailLower = user.email?.toLowerCase();
  if (!emailLower) return false;

  const isBootstrappedAdmin =
    emailLower === 'kokomochristianfellowship@gmail.com' ||
    emailLower === 'lucasfarmer2008@gmail.com';
  const adminDocRef = doc(db, 'admins', user.uid);
  
  if (isBootstrappedAdmin) {
    try {
      await setDoc(adminDocRef, {
        email: emailLower,
        name: user.displayName || (emailLower === 'kokomochristianfellowship@gmail.com' ? 'KCF Admin' : 'Lucas Farmer'),
        photoURL: user.photoURL || '',
        role: 'owner',
        status: 'Active',
        seededAt: serverTimestamp()
      }, { merge: true });
      return true;
    } catch (e) {
      console.warn('Seeding admin document failed (User might not have write access yet or DB syncing items): ', e);
    }
    return true;
  }

  // If not bootstrapped owner, check if the admin doc already exists
  try {
    const adminSnap = await getDocFromServer(adminDocRef).catch(() => null);
    if (adminSnap && adminSnap.exists()) {
      return true;
    }
  } catch (e) {
    // Ignore error
  }

  // Check if they have an active pending invite matching their Google email
  try {
    let pendingInvite: any = null;
    let inviteDocId: string | null = null;

    // 1. Check direct email-based invite document first (most robust & matches our security rules)
    try {
      const directInviteRef = doc(db, 'invites', emailLower);
      const directInviteSnap = await getDocFromServer(directInviteRef);
      if (directInviteSnap.exists()) {
        const data = directInviteSnap.data();
        if (!data.usedAt) {
          pendingInvite = data;
          inviteDocId = emailLower;
        }
      }
    } catch (e) {
      // Ignore and fall back to query
    }

    // 2. Query fallback (for token-based or manual invites created earlier)
    if (!pendingInvite) {
      const invitesCol = collection(db, 'invites');
      const q = query(invitesCol, where('email', '==', emailLower));
      const snap = await getDocs(q);
      
      for (const d of snap.docs) {
        const data = d.data();
        if (!data.usedAt) {
          pendingInvite = data;
          inviteDocId = d.id;
          break;
        }
      }
    }

    if (pendingInvite && inviteDocId) {
      // 1. Try marking the invite as used (allows rule validation, but proceed even if it fails due to rule updates)
      try {
        await updateDoc(doc(db, 'invites', inviteDocId), {
          usedAt: serverTimestamp(),
          usedBy: user.uid
        });
      } catch (err) {
        console.warn('Could not update invite document usedBy/usedAt (Continuing with admin creation anyway):', err);
      }

      // 2. Provision admin profile!
      await setDoc(adminDocRef, {
        email: emailLower,
        name: user.displayName || pendingInvite.name || emailLower.split('@')[0],
        photoURL: user.photoURL || '',
        role: pendingInvite.role || 'editor',
        status: 'Active',
        invitedBy: inviteDocId,
        assignedAt: serverTimestamp(),
      });

      return true;
    }
  } catch (err) {
    console.warn('Checking/provisioning from invite failed: ', err);
  }

  return false;
}

export async function signInWithGooglePopup() {
  const provider = new GoogleAuthProvider();
  try {
    const result = await signInWithPopup(auth, provider);
    await setupAdminProfileIfRequired(result.user);
    return result.user;
  } catch (error) {
    console.error('Google Sign-in failed: ', error);
    throw error;
  }
}

/**
 * Register a user for an event
 */
export async function registerForEvent(eventId: string, name: string, email: string, phone?: string) {
  const regsCol = collection(db, 'registrations');
  try {
    const docRef = await addDoc(regsCol, {
      eventId,
      name,
      email: email.toLowerCase().trim(),
      phone: phone || '',
      registeredAt: serverTimestamp()
    });
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'registrations');
  }
}

/**
 * Subscribe to registrations for a specific event
 */
export function subscribeToRegistrationsForEvent(eventId: string, callback: (regs: any[]) => void) {
  const regsCol = collection(db, 'registrations');
  const q = query(regsCol, where('eventId', '==', eventId));
  return onSnapshot(q, (snapshot) => {
    const list: any[] = [];
    snapshot.forEach((snap) => {
      list.push({ id: snap.id, ...snap.data() });
    });
    callback(list);
  }, (error) => {
    handleFirestoreError(error, OperationType.LIST, `registrations?eventId=${eventId}`);
  });
}

/**
 * Subscribe to all registrations
 */
export function subscribeToAllRegistrations(callback: (regs: any[]) => void) {
  const regsCol = collection(db, 'registrations');
  return onSnapshot(regsCol, (snapshot) => {
    const list: any[] = [];
    snapshot.forEach((snap) => {
      list.push({ id: snap.id, ...snap.data() });
    });
    callback(list);
  }, (error) => {
    handleFirestoreError(error, OperationType.LIST, 'registrations');
  });
}

/**
 * Provision a new dashboard user immediately in Firebase Auth + Firestore `admins`
 * using a secondary FirebaseApp so the current admin stays signed in.
 */
export async function provisionUserAccountInFirebase(params: {
  name: string;
  email: string;
  password: string;
  role: 'admin' | 'editor';
  notes?: string;
}) {
  const cleanEmail = params.email.toLowerCase().trim();
  const cleanName = params.name.trim();
  const cleanPassword = params.password.trim();
  const secondaryAppName = `user-provision-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryAppName);
  const secondaryAuth = getAuth(secondaryApp);

  try {
    let uid: string;
    try {
      const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, cleanPassword);
      uid = cred.user.uid;
      if (cleanName) {
        await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
      }
    } catch (authErr: any) {
      if (authErr?.code === 'auth/email-already-in-use') {
        try {
          const existingCred = await signInWithEmailAndPassword(secondaryAuth, cleanEmail, cleanPassword);
          uid = existingCred.user.uid;
        } catch (signInErr: any) {
          throw new Error(
            `An account for "${cleanEmail}" already exists in Firebase Authentication with a different password or sign-in method.`
          );
        }
      } else if (authErr?.code === 'auth/operation-not-allowed') {
        throw new Error(
          "Email/Password sign-in is not enabled in Firebase Console. Go to Authentication → Sign-in method and enable Email/Password first."
        );
      } else if (authErr?.code === 'auth/weak-password') {
        throw new Error("Password must be at least 6 characters long for Firebase Authentication.");
      } else {
        throw authErr;
      }
    }

    try {
      await setDoc(doc(db, 'admins', uid), {
        email: cleanEmail,
        name: cleanName || cleanEmail.split('@')[0],
        photoURL: '',
        role: params.role,
        status: 'Active',
        notes: (params.notes || '').trim(),
        assignedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `admins/${uid}`);
    }

    // Remove any stale pending invite for this email so it isn't duplicated in the directory
    await deleteDoc(doc(db, 'invites', cleanEmail)).catch(() => {});

    return { uid, email: cleanEmail };
  } finally {
    await signOut(secondaryAuth).catch(() => {});
    await deleteApp(secondaryApp).catch(() => {});
  }
}

