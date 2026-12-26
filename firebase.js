// firebase.js - lets your unchanged script.js run on Firebase
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import * as A from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import * as F from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// >>> THE ONLY THING YOU CHANGE: paste your config from the Firebase console <<<
const firebaseConfig = {
  apiKey: "AIzaSyAHyF-3crtn_qpUPFqT41uqwZHbsmSeRHU",
  authDomain: "teachme-c65b1.firebaseapp.com",
  projectId: "teachme-c65b1",
  storageBucket: "teachme-c65b1.firebasestorage.app",
  messagingSenderId: "74931811321",
  appId: "1:74931811321:web:443031cebd4d626f31c328",
  measurementId: "G-2Y4WN26EGC"
};

const fb = initializeApp(firebaseConfig);
const auth = A.getAuth(fb);
const fs = F.getFirestore(fb);

// Turn thrown errors into { error }, the way your script expects
async function safe(work) {
  try { return { error: null, ...(await work()) }; }
  catch (error) { return { data: null, error }; }
}

async function find(table, filters) {
  const byId = filters.find(f => f[0] === "id" && f[1] === "==");
  let rows;
  if (byId) {
    const s = await F.getDoc(F.doc(fs, table, byId[2]));
    rows = s.exists() ? [{ ...s.data(), id: s.id }] : [];
  } else {
    const wheres = filters.filter(f => f[1] === "==").map(f => F.where(f[0], "==", f[2]));
    const s = await F.getDocs(F.query(F.collection(fs, table), ...wheres));
    rows = s.docs.map(d => ({ ...d.data(), id: d.id }));
  }
  return rows.filter(r => filters.every(([k, op, v]) =>
    op === "==" ? r[k] === v :
    op === "in" ? v.includes(r[k]) :
    String(r[k]).toLowerCase().includes(v)));
}

// Fixed ids stop the same enrollment or certificate being made twice
function newId(table, row) {
  if (row.id) return row.id;
  if (table === "enrollments" || table === "certificates") return row.student_id + "_" + row.course_id;
  if (table === "progress") return row.student_id + "_" + row.lesson_id;
  return F.doc(F.collection(fs, table)).id;
}

// Deleting a parent also deletes its children
async function remove(table, row) {
  const children = {
    courses: [["lessons","course_id"], ["quiz_questions","course_id"], ["enrollments","course_id"],
              ["certificates","course_id"], ["quiz_attempts","course_id"]],
    quiz_questions: [["quiz_options","question_id"]]
  }[table] || [];
  for (const [child, key] of children)
    for (const r of await find(child, [[key, "==", row.id]])) await remove(child, r);
  await F.deleteDoc(F.doc(fs, table, row.id));
}

function from(table) {
  const filters = [];
  let action = "select", payload, cols = "*", opts = {}, sort, max, one = false;

  async function run() {
    if (action === "insert" || action === "upsert") {
      const made = [];
      for (const row of [].concat(payload)) {
        const id = newId(table, row);
        const now = new Date().toISOString();
        const full = { created_at: now, ...row, id };
        if (table === "certificates") full.issued_at = now;
        await F.setDoc(F.doc(fs, table, id), full);
        made.push(full);
      }
      return { data: one ? made[0] : made };
    }
    let rows = await find(table, filters);
    if (action === "update") {
      for (const r of rows) await F.updateDoc(F.doc(fs, table, r.id), payload);
      return { data: null };
    }
    if (action === "delete") {
      for (const r of rows) await remove(table, r);
      return { data: null };
    }
    if (opts.head) return { count: rows.length };
    if (sort) rows.sort((a, b) => (a[sort[0]] > b[sort[0]] ? 1 : -1) * sort[1]);
    if (max) rows = rows.slice(0, max);
    if (cols.includes("quiz_options("))
      for (const r of rows) r.quiz_options = await find("quiz_options", [["question_id","==",r.id]]);
    if (cols.includes("courses("))
      for (const r of rows) r.courses = (await find("courses", [["id","==",r.course_id]]))[0];
    return { data: one ? rows[0] || null : rows, count: rows.length };
  }

  const q = {
    select(c = "*", o = {}) { cols = c; opts = o; return q; },
    insert(p) { action = "insert"; payload = p; return q; },
    upsert(p) { action = "upsert"; payload = p; return q; },
    update(p) { action = "update"; payload = p; return q; },
    delete() { action = "delete"; return q; },
    eq(k, v) { filters.push([k, "==", v]); return q; },
    in(k, v) { filters.push([k, "in", v]); return q; },
    ilike(k, v) { filters.push([k, "like", v.replaceAll("%", "").toLowerCase()]); return q; },
    order(k, o = {}) { sort = [k, o.ascending === false ? -1 : 1]; return q; },
    limit(n) { max = n; return q; },
    single() { one = true; return q; },
    maybeSingle() { one = true; return q; },
    then(done, fail) { return safe(run).then(done, fail); }
  };
  return q;
}

// ---------- YouTube instead of video uploads ----------
const embed = url => {
  const m = String(url).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/);
  return m ? "https://www.youtube.com/embed/" + m[1] : "";
};
const links = {};
const storage = {
  from: () => ({
    async upload(path, file) {
      if (!embed(file.name)) return { error: { message: "Paste a YouTube link." } };
      links[path] = file.name;
      return { error: null };
    },
    getPublicUrl: path => ({ data: { publicUrl: links[path] } }),
    async remove() { return { error: null }; }
  })
};

// Change the file boxes into link boxes, and <video> into a YouTube player
new MutationObserver(() => {
  document.querySelectorAll("#lFile[type=file], #editLFile[type=file]").forEach(input => {
    input.type = "url";
    input.placeholder = "https://youtu.be/...";
    input.previousElementSibling.textContent = "YouTube link";
    Object.defineProperty(input, "files", { get: () => {
      const v = input.value.trim();
      return v ? [{ type: "video/youtube", name: v }] : [];
    }});
  });
  document.querySelectorAll(".videoBox video").forEach(video => {
    const frame = document.createElement("iframe");
    frame.src = embed(video.getAttribute("src"));
    frame.allowFullscreen = true;
    frame.style.cssText = "display:block;width:100%;aspect-ratio:16/9;border:0";
    video.replaceWith(frame);
  });
}).observe(document.documentElement, { childList: true, subtree: true });

// ---------- Pretend to be the Supabase library ----------
const wrap = u => u && { id: u.uid };
const client = {
  from,
  storage,
  rpc: (name, { p_course_id }) => safe(async () => {
    const rows = await find("lessons", [["course_id","==",p_course_id]]);
    rows.sort((a, b) => a.position - b.position);
    return { data: name === "course_lesson_count" ? rows.length : rows };
  }),
  auth: {
    onAuthStateChange() {},
    async getSession() {
      await auth.authStateReady();
      return { data: { session: auth.currentUser && { user: wrap(auth.currentUser) } } };
    },
    signOut: () => A.signOut(auth),
    signInWithPassword: ({ email, password }) => safe(async () => {
      await A.signInWithEmailAndPassword(auth, email, password);
      return {};
    }),
    signUp: ({ email, password }) => safe(async () => {
      const r = await A.createUserWithEmailAndPassword(auth, email, password);
      return { data: { user: wrap(r.user) } };
    }),
    updateUser: ({ password }) => safe(async () => {
      await A.updatePassword(auth.currentUser, password);
      return {};
    })
  }
};
window.supabase = { createClient: () => client };
// ---------- Google login ----------
async function googleLogin() {
  try {
    const { user } = await A.signInWithPopup(auth, new A.GoogleAuthProvider());
    const ref = F.doc(fs, "profiles", user.uid);
    const snap = await F.getDoc(ref);
    if (!snap.exists()) {   // first time, so this is "sign up"
      await F.setDoc(ref, {
        id: user.uid,
        name: user.displayName || "Student",
        username: user.email.split("@")[0].toLowerCase(),
        role: "student",
        status: "active"
      });
    }
    location.reload();
  } catch (err) {
    alert(err.message);
  }
}

new MutationObserver(() => {
  const submit = document.querySelector('[data-action="authSubmit"]');
  if (!submit || document.getElementById("googleBtn")) return;
  const btn = document.createElement("button");
  btn.id = "googleBtn";
  btn.type = "button";
  btn.className = "btn ghost wide";
  btn.style.marginTop = "10px";
  btn.textContent = "Continue with Google";
  btn.onclick = googleLogin;
  submit.after(btn);
}).observe(document.documentElement, { childList: true, subtree: true });
