
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(currentDir, "../data");
const dataFile = path.join(dataDir, "students.json");

let students = {};
let writeQueue = Promise.resolve();

// تحميل قاعدة بيانات الطلاب
const ready = (async () => {
  await fs.mkdir(dataDir, { recursive: true });

  try {
    const content = await fs.readFile(dataFile, "utf8");
    const data = JSON.parse(content);

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("صيغة ملف الطلاب غير صحيحة.");
    }

    students = data;
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }

    await fs.writeFile(dataFile, "{}", "utf8");
  }
})();

// حفظ البيانات
async function saveDatabase() {
  const snapshot = JSON.stringify(students, null, 2);

  writeQueue = writeQueue
    .catch(() => {})
    .then(() => fs.writeFile(dataFile, snapshot, "utf8"));

  return writeQueue;
}

// جلب بيانات طالب
export async function getStudent(sender) {
  await ready;

  return students[sender]
    ? { ...students[sender] }
    : null;
}

// إنشاء ملف طالب جديد
export async function getOrCreateStudent(sender) {
  await ready;

  if (!students[sender]) {
    students[sender] = {
      name: null,
      language: "ar",
      level: null,
      preferences: [],
      progress: {},
      onboardingStep: "start",
      createdAt: new Date().toISOString()
    };

    await saveDatabase();
  }

  return { ...students[sender] };
}

// تحديث بيانات طالب
export async function updateStudent(sender, updates) {
  await ready;

  if (!students[sender]) {
    throw new Error("ملف الطالب غير موجود.");
  }

  students[sender] = {
    ...students[sender],
    ...updates,
    updatedAt: new Date().toISOString()
  };

  await saveDatabase();

  return { ...students[sender] };
}

// التسجيل التلقائي للطلاب
export async function processOnboarding(sender, text) {
  const student = await getOrCreateStudent(sender);

  if (student.onboardingStep === "completed") {
    return {
      completed: true,
      profile: student,
      reply: null
    };
  }

  // أول رسالة لا تُعتبر اسماً
  if (student.onboardingStep === "start") {
    await updateStudent(sender, {
      onboardingStep: "name"
    });

    return {
      completed: false,
      reply: "مرحباً! ما الاسم الذي تفضل أن أناديك به؟"
    };
  }

  const answer = String(text || "").trim();

  if (!answer) {
    return {
      completed: false,
      reply: "اكتب إجابتك حتى نكمل إعداد ملفك."
    };
  }

  // تسجيل الاسم
  if (student.onboardingStep === "name") {
    if (answer.length > 40) {
      return {
        completed: false,
        reply: "الاسم طويل جداً. اكتب اسماً لا يتجاوز 40 حرفاً."
      };
    }

    await updateStudent(sender, {
      name: answer,
      onboardingStep: "language"
    });

    return {
      completed: false,
      reply: "ما اللغة التي تفضلها؟ اكتب: العربية أو English."
    };
  }

  // تسجيل اللغة
  if (student.onboardingStep === "language") {
    const english = /^(english|إنجليزي|الإنجليزية)$/i.test(answer);
    const arabic = /^(العربية|عربي|arabic)$/i.test(answer);

    if (!english && !arabic) {
      return {
        completed: false,
        reply: "اختر لغة واضحة: العربية أو English."
      };
    }

    await updateStudent(sender, {
      language: english ? "en" : "ar",
      onboardingStep: "level"
    });

    return {
      completed: false,
      reply: "ما مستواك في البرمجة؟ مبتدئ، متوسط، أم متقدم؟"
    };
  }

  // تسجيل مستوى البرمجة
  if (student.onboardingStep === "level") {
    const levelMap = {
      "مبتدئ": "مبتدئ",
      "متوسط": "متوسط",
      "متقدم": "متقدم",
      "beginner": "مبتدئ",
      "intermediate": "متوسط",
      "advanced": "متقدم"
    };

    const level = levelMap[answer.toLowerCase()];

    if (!level) {
      return {
        completed: false,
        reply: "اختر أحد المستويات: مبتدئ، متوسط، أو متقدم."
      };
    }

    await updateStudent(sender, {
      level,
      onboardingStep: "completed"
    });

    const profile = await getStudent(sender);

    return {
      completed: true,
      profile,
      reply: `اكتمل إعداد ملفك يا ${profile.name}!\nيمكنك الآن التحدث معي مباشرة دون علامة !.`
    };
  }

  return {
    completed: false,
    reply: "حدثت مشكلة في التسجيل. يرجى المحاولة مجدداً."
  };
}

