import './style.css';

const DB_NAME = 'ar-marker-local';
const DB_VERSION = 1;
const STORE_NAME = 'projects';

const el = (id) => document.getElementById(id);
const form = el('project-form');
const nameInput = el('project-name');
const markerInput = el('marker-file');
const contentInput = el('content-file');
const markerName = el('marker-name');
const contentName = el('content-name');
const createButton = el('create-project');
const progressWrap = el('compile-progress-wrap');
const progressBar = el('compile-progress');
const progressLabel = el('compile-progress-label');
const message = el('form-message');
const projectsList = el('projects-list');
const emptyState = el('empty-state');
const arOverlay = el('ar-overlay');
const arHost = el('ar-scene-host');
const arStatus = el('ar-status');
const arTitle = el('ar-title');
const soundButton = el('sound-toggle');
const closeArButton = el('close-ar');

let database;
let activeScanner = null;

function setMessage(text, type = 'info') {
  message.textContent = text;
  message.dataset.type = type;
}

function setProgress(value, label) {
  const safeValue = Math.max(0, Math.min(100, Math.round(value)));
  progressWrap.hidden = false;
  progressBar.value = safeValue;
  progressLabel.textContent = label || (safeValue + '%');
}

function resetProgress() {
  progressWrap.hidden = true;
  progressBar.value = 0;
  progressLabel.textContent = '';
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('هذا المتصفح لا يدعم التخزين المحلي المطلوب.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('تعذر فتح التخزين المحلي.'));
  });
}

function storeRequest(mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = action(transaction.objectStore(STORE_NAME));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('تعذر الوصول إلى المشروع.'));
    transaction.onabort = () => reject(transaction.error || new Error('تم إلغاء عملية التخزين.'));
  });
}

function saveProject(project) {
  return storeRequest('readwrite', (store) => store.put(project));
}

function getAllProjects() {
  return storeRequest('readonly', (store) => store.getAll());
}

function getProject(id) {
  return storeRequest('readonly', (store) => store.get(id));
}

function removeProject(id) {
  return storeRequest('readwrite', (store) => store.delete(id));
}

function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date(timestamp));
}

async function renderProjects() {
  const projects = await getAllProjects();
  projects.sort((a, b) => b.createdAt - a.createdAt);
  projectsList.replaceChildren();
  emptyState.hidden = projects.length > 0;

  for (const project of projects) {
    const card = createElement('article', 'project-card');
    const preview = createElement('div', 'project-preview');
    const previewUrl = URL.createObjectURL(project.markerBlob);
    const image = createElement('img', 'project-preview-image');
    image.src = previewUrl;
    image.alt = 'ماركر ' + project.name;
    image.onload = () => URL.revokeObjectURL(previewUrl);
    image.onerror = () => URL.revokeObjectURL(previewUrl);
    preview.append(image);

    const body = createElement('div', 'project-card-body');
    const title = createElement('h3', 'project-title', project.name);
    const mediaLabel = project.contentType.startsWith('video/') ? 'فيديو' : 'صورة';
    const details = createElement('p', 'project-details', mediaLabel + ' · ' + formatDate(project.createdAt));
    const actions = createElement('div', 'project-actions');

    const openButton = createElement('button', 'button button-primary', 'تشغيل AR');
    openButton.type = 'button';
    openButton.addEventListener('click', () => launchScanner(project.id));

    const deleteButton = createElement('button', 'button button-quiet', 'حذف');
    deleteButton.type = 'button';
    deleteButton.addEventListener('click', async () => {
      const confirmed = window.confirm('حذف مشروع «' + project.name + '» من هذا الجهاز؟');
      if (!confirmed) return;
      try {
        await removeProject(project.id);
        await renderProjects();
        setMessage('تم حذف المشروع من هذا الجهاز.', 'success');
      } catch (error) {
        setMessage(error.message, 'error');
      }
    });

    actions.append(openButton, deleteButton);
    body.append(title, details, actions);
    card.append(preview, body);
    projectsList.append(card);
  }
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({
      image,
      objectUrl,
      width: image.naturalWidth,
      height: image.naturalHeight
    });
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذر قراءة صورة الماركر. جرّب صورة أخرى.'));
    };
    image.src = objectUrl;
  });
}

async function compileMarker(file) {
  const Compiler = window.MINDAR && window.MINDAR.IMAGE && window.MINDAR.IMAGE.Compiler;
  if (typeof Compiler !== 'function') {
    throw new Error('محرك MindAR لم يُحمّل. تحقق من اتصال الإنترنت ثم أعد فتح الصفحة.');
  }

  const loaded = await loadImage(file);
  try {
    const compiler = new Compiler();
    await compiler.compileImageTargets([loaded.image], (progress) => {
      const percent = progress <= 1 ? progress * 100 : progress;
      setProgress(percent, 'تحليل الماركر ' + Math.round(percent) + '%');
    });
    const output = await compiler.exportData();
    if (!output) throw new Error('لم ينتج المحرك ملف تتبع صالحاً.');
    return {
      mindBlob: new Blob([output], { type: 'application/octet-stream' }),
      markerWidth: loaded.width,
      markerHeight: loaded.height
    };
  } finally {
    URL.revokeObjectURL(loaded.objectUrl);
  }
}

function validateFiles(markerFile, contentFile) {
  if (!markerFile || !markerFile.type.startsWith('image/')) {
    throw new Error('اختر صورة واضحة للماركر.');
  }
  if (!contentFile || !(contentFile.type.startsWith('image/') || contentFile.type.startsWith('video/'))) {
    throw new Error('اختر صورة أو فيديو للمحتوى.');
  }
  if (markerFile.size > 30 * 1024 * 1024) {
    throw new Error('حجم صورة الماركر كبير جداً. استخدم صورة أقل من 30 ميغابايت.');
  }
  if (contentFile.size > 250 * 1024 * 1024) {
    throw new Error('حجم المحتوى أكبر من 250 ميغابايت.');
  }
}

async function handleCreateProject(event) {
  event.preventDefault();
  if (createButton.disabled) return;

  const markerFile = markerInput.files && markerInput.files[0];
  const contentFile = contentInput.files && contentInput.files[0];

  try {
    validateFiles(markerFile, contentFile);
    createButton.disabled = true;
    createButton.textContent = 'جارٍ تجهيز المشروع…';
    setMessage('يجري تحليل صورة الماركر على هذا الجهاز. لا تغلق الصفحة.', 'info');
    setProgress(0, 'بدء التحليل');

    const compiled = await compileMarker(markerFile);
    const project = {
      id: (crypto.randomUUID ? crypto.randomUUID() : (Date.now() + '-' + Math.random().toString(16).slice(2))),
      name: nameInput.value.trim() || ('مشروع ' + new Date().toLocaleDateString('ar')),
      markerBlob: markerFile,
      contentBlob: contentFile,
      mindBlob: compiled.mindBlob,
      markerWidth: compiled.markerWidth,
      markerHeight: compiled.markerHeight,
      contentType: contentFile.type,
      createdAt: Date.now()
    };

    await saveProject(project);
    form.reset();
    markerName.textContent = 'لم يتم اختيار صورة';
    contentName.textContent = 'لم يتم اختيار محتوى';
    resetProgress();
    await renderProjects();
    setMessage('تم إنشاء المشروع وحفظه على هذا الجهاز بنجاح.', 'success');
  } catch (error) {
    resetProgress();
    setMessage((error && error.message) || 'حدث خطأ غير متوقع أثناء إنشاء المشروع.', 'error');
  } finally {
    createButton.disabled = false;
    createButton.textContent = 'إنشاء المشروع';
  }
}

function setArStatus(text, type = 'info') {
  arStatus.textContent = text;
  arStatus.dataset.type = type;
}

function revokeScannerUrls(scanner) {
  for (const url of scanner.urls) URL.revokeObjectURL(url);
  scanner.urls.length = 0;
}

async function stopScanner() {
  const scanner = activeScanner;
  activeScanner = null;

  if (scanner && scanner.video) {
    scanner.video.pause();
    scanner.video.removeAttribute('src');
    scanner.video.load();
  }

  if (scanner && scanner.scene) {
    try {
      const system = scanner.scene.systems && scanner.scene.systems['mindar-image-system'];
      if (system) system.stop();
    } catch {
      // The scene may not have finished initializing.
    }
    scanner.scene.remove();
  }

  if (scanner) revokeScannerUrls(scanner);
  arHost.replaceChildren();
  arOverlay.hidden = true;
  document.body.classList.remove('ar-open');
}

async function launchScanner(projectId) {
  try {
    if (!window.isSecureContext) {
      throw new Error('يلزم فتح التطبيق عبر HTTPS حتى تعمل الكاميرا.');
    }
    if (!window.AFRAME) {
      throw new Error('تعذر تحميل محرك A-Frame. تحقق من اتصال الإنترنت.');
    }

    const project = await getProject(projectId);
    if (!project) throw new Error('لم يعد هذا المشروع موجوداً في التخزين المحلي.');

    await stopScanner();

    const scanner = { scene: null, video: null, urls: [], soundEnabled: false };
    activeScanner = scanner;
    arTitle.textContent = project.name;
    arOverlay.hidden = false;
    document.body.classList.add('ar-open');
    soundButton.hidden = !project.contentType.startsWith('video/');
    soundButton.textContent = 'تشغيل الصوت';
    setArStatus('جارٍ تشغيل الكاميرا وتحميل الماركر…');

    const targetUrl = URL.createObjectURL(project.mindBlob);
    const contentUrl = URL.createObjectURL(project.contentBlob);
    scanner.urls.push(targetUrl, contentUrl);

    const scene = document.createElement('a-scene');
    scanner.scene = scene;
    scene.setAttribute('mindar-image',
      'imageTargetSrc: ' + targetUrl + '; autoStart: true; uiLoading: no; uiScanning: no; maxTrack: 1; filterMinCF: 0.0001; filterBeta: 0.001');
    scene.setAttribute('embedded', '');
    scene.setAttribute('color-space', 'sRGB');
    scene.setAttribute('renderer', 'colorManagement: true; physicallyCorrectLights: true');
    scene.setAttribute('vr-mode-ui', 'enabled: false');
    scene.setAttribute('device-orientation-permission-ui', 'enabled: false');

    const assets = document.createElement('a-assets');
    assets.setAttribute('timeout', '20000');

    const isVideo = project.contentType.startsWith('video/');
    const media = document.createElement(isVideo ? 'video' : 'img');
    media.id = 'ar-local-content';
    media.src = contentUrl;
    if (isVideo) {
      media.autoplay = false;
      media.loop = true;
      media.muted = true;
      media.playsInline = true;
      media.setAttribute('playsinline', '');
      media.preload = 'auto';
      scanner.video = media;
    } else {
      media.alt = '';
    }
    assets.append(media);

    const camera = document.createElement('a-camera');
    camera.setAttribute('position', '0 0 0');
    camera.setAttribute('look-controls', 'enabled: false');

    const target = document.createElement('a-entity');
    target.setAttribute('mindar-image-target', 'targetIndex: 0');

    const markerRatio = project.markerHeight / project.markerWidth;
    const plane = document.createElement('a-plane');
    plane.setAttribute('position', '0 0 0.01');
    plane.setAttribute('material', 'shader: flat; side: double; transparent: true');
    plane.setAttribute('src', '#ar-local-content');

    function fitContent(width, height) {
      if (!width || !height) return;
      const contentRatio = height / width;
      const targetRatio = markerRatio;
      const planeWidth = contentRatio > targetRatio ? targetRatio / contentRatio : 1;
      const planeHeight = contentRatio > targetRatio ? targetRatio : contentRatio;
      plane.setAttribute('width', String(planeWidth));
      plane.setAttribute('height', String(planeHeight));
    }

    if (isVideo) {
      media.addEventListener('loadedmetadata', () => fitContent(media.videoWidth, media.videoHeight), { once: true });
    } else {
      media.addEventListener('load', () => fitContent(media.naturalWidth, media.naturalHeight), { once: true });
    }

    target.append(plane);
    scene.append(assets, camera, target);

    scene.addEventListener('arReady', () => {
      if (activeScanner === scanner) setArStatus('الكاميرا جاهزة. وجّهها نحو صورة الماركر.', 'success');
    });
    scene.addEventListener('arError', () => {
      if (activeScanner === scanner) {
        setArStatus('تعذر تشغيل الكاميرا. اسمح بإذن الكاميرا وتأكد من عدم استخدامها في تطبيق آخر.', 'error');
      }
    });
    target.addEventListener('targetFound', () => {
      if (activeScanner !== scanner) return;
      setArStatus('تم التعرف على الماركر', 'success');
      if (scanner.video) {
        scanner.video.play().catch(() => {
          setArStatus('تم التعرف على الماركر. اضغط تشغيل الصوت/الفيديو إذا لزم.', 'info');
        });
      }
    });
    target.addEventListener('targetLost', () => {
      if (activeScanner !== scanner) return;
      setArStatus('الماركر خارج مجال الكاميرا', 'info');
      if (scanner.video) scanner.video.pause();
    });

    arHost.replaceChildren(scene);
    window.setTimeout(() => {
      if (activeScanner === scanner && !scene.hasLoaded) setArStatus('جارٍ تهيئة محرك التتبع…');
    }, 1200);
  } catch (error) {
    setMessage((error && error.message) || 'تعذر تشغيل تجربة AR.', 'error');
    await stopScanner();
  }
}

markerInput.addEventListener('change', () => {
  markerName.textContent = (markerInput.files && markerInput.files[0] && markerInput.files[0].name) || 'لم يتم اختيار صورة';
});
contentInput.addEventListener('change', () => {
  contentName.textContent = (contentInput.files && contentInput.files[0] && contentInput.files[0].name) || 'لم يتم اختيار محتوى';
});
form.addEventListener('submit', handleCreateProject);
closeArButton.addEventListener('click', stopScanner);

soundButton.addEventListener('click', async () => {
  const scanner = activeScanner;
  if (!scanner || !scanner.video) return;
  scanner.soundEnabled = !scanner.soundEnabled;
  scanner.video.muted = !scanner.soundEnabled;
  soundButton.textContent = scanner.soundEnabled ? 'كتم الصوت' : 'تشغيل الصوت';
  if (!scanner.video.paused) return;
  try {
    await scanner.video.play();
  } catch {
    setArStatus('تعذر تشغيل الفيديو. أعد توجيه الكاميرا إلى الماركر.', 'error');
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && activeScanner && activeScanner.video) activeScanner.video.pause();
});

async function initialize() {
  try {
    database = await openDatabase();
    await renderProjects();
    setMessage('مشاريعك تُحفظ داخل هذا الجهاز فقط.', 'info');
  } catch (error) {
    setMessage((error && error.message) || 'تعذر تشغيل التخزين المحلي.', 'error');
    createButton.disabled = true;
  }
}

initialize();
