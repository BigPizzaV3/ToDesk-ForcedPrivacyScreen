'use strict';

const mainModule = Process.enumerateModules()[0];
const base = mainModule.base;

console.log(`[+] mainModule=${mainModule.name} base=${base}`);

function addr(off) {
  return base.add(off);
}

function safeReadU32(p) {
  try { return p.readU32(); } catch (_) { return null; }
}

function safeReadU8(p) {
  try { return p.readU8(); } catch (_) { return null; }
}

function writeStdString(p, s) {
  const bytes = Memory.allocUtf8String(s);
  const len = s.length;

  if (len <= 0x0f) {
    Memory.copy(p, bytes, len + 1);
    p.add(0x10).writeU64(len);
    p.add(0x18).writeU64(0x0f);
    return;
  }

  const buf = Memory.alloc(len + 1);
  Memory.copy(buf, bytes, len + 1);
  p.writePointer(buf);
  p.add(0x10).writeU64(len);
  p.add(0x18).writeU64(len);
}

function readStdString(p) {
  try {
    const size = p.add(0x10).readU64().toNumber();
    const cap = p.add(0x18).readU64().toNumber();

    if (size === 0) return "";
    if (size > 0x10000) return `<bad-size:${size}>`;

    if (cap <= 0x0f) {
      return p.readUtf8String(size);
    }

    const buf = p.readPointer();
    if (buf.isNull()) return "<null>";
    return buf.readUtf8String(size);
  } catch (e) {
    return `<read-failed:${e}>`;
  }
}

function dumpPrivacyObject(tag, p) {
  if (!p || p.isNull()) {
    console.log(`[${tag}] null`);
    return;
  }

  const currentMode = safeReadU32(p.add(0x158));
  const imageUrl = readStdString(p.add(0x268));
  const imageMd5 = readStdString(p.add(0x288));
  const privacyState = safeReadU32(p.add(0x2A0));
  const dirtyFlag = safeReadU8(p.add(0x21));

  console.log(
    `[${tag}] obj=${p}` +
    ` currentMode(+344)=${currentMode}` +
    ` privacyState(+672)=${privacyState}` +
    ` dirtyFlag(+33)=${dirtyFlag}` +
    ` imageUrl(+616)="${imageUrl}"` +
    ` imageMd5(+648)="${imageMd5}"`
  );
}

function describeState(s) {
  switch (s) {
    case 0: return '0/关闭或无状态';
    case 1: return '1/普通隐私屏或黑屏';
    case 2: return '2/ForbiddenMonitor或请求开启态';
    default: return `${s}/未知`;
  }
}

function hook(name, off, cb) {
  const p = addr(off);
  console.log(`[+] hook ${name} @ ${p}`);
  Interceptor.attach(p, cb);
}

const force = {
  enabled: true,
  fakeMonitorCount: 2,
  fakeOsClass: 3,
  fakeBuild: 19045,
  forceShowImageSuccess: true,
  fallbackImageUrl: 'a',
  fallbackImageMd5: 'b'
};

let lastDecisionObj = ptr(0);
let lastImageUrlPtr = ptr(0);
let lastImageMd5Ptr = ptr(0);
let lastLocalSession = ptr(0);
let lastScreenUpdater = ptr(0);
let lastRtcClientWork = ptr(0);

function seedLocalSession(localSession, reason) {
  if (!force.enabled || localSession.isNull()) return;
  try {
    localSession.add(0x2A0).writeU32(1);
    writeStdString(localSession.add(0x3B0), force.fallbackImageUrl);
    writeStdString(localSession.add(0x3D0), force.fallbackImageMd5);
    console.log(`[seedLocalSession:${reason}] privacy_screen=1 url="${readStdString(localSession.add(0x3B0))}" md5="${readStdString(localSession.add(0x3D0))}"`);
  } catch (e) {
    console.log(`[seedLocalSession:${reason}] failed: ${e}`);
  }
}

function seedDecisionObject(obj, reason) {
  if (!force.enabled || obj.isNull()) return;
  try {
    obj.add(0x158).writeU32(0);
    writeStdString(obj.add(0x268), force.fallbackImageUrl);
    writeStdString(obj.add(0x288), force.fallbackImageMd5);
    obj.add(0x21).writeU8(1);
    console.log(`[seedDecisionObject:${reason}] currentMode=0 url="${readStdString(obj.add(0x268))}" md5="${readStdString(obj.add(0x288))}"`);
  } catch (e) {
    console.log(`[seedDecisionObject:${reason}] failed: ${e}`);
  }
}

function callDecision(fnOff, obj, state, urlPtr, md5Ptr, where) {
  if (!force.enabled || obj.isNull() || urlPtr.isNull() || md5Ptr.isNull()) return;
  try {
    const beforeMode = safeReadU32(obj.add(0x158));
    if (beforeMode === state) {
      obj.add(0x158).writeU32(0);
      console.log(`[callDecision:${where}] reset currentMode ${beforeMode} -> 0 before requesting state=${state}`);
    }
    const fn = new NativeFunction(addr(fnOff), 'uint', ['pointer', 'int', 'pointer', 'pointer']);
    const r = fn(obj, state, urlPtr, md5Ptr);
    console.log(`[callDecision:${where}] off=0x${fnOff.toString(16)} state=${state} -> ${r} currentMode=${safeReadU32(obj.add(0x158))}`);
  } catch (e) {
    console.log(`[callDecision:${where}] failed: ${e}`);
  }
}

function tryForceOpenFromDecision(where) {
  if (!force.enabled) return;
  if (lastDecisionObj.isNull() || lastImageUrlPtr.isNull() || lastImageMd5Ptr.isNull()) {
    console.log(`[forceOpen:${where}] skipped: missing cached pointers`);
    return;
  }

  try {
    const fn = new NativeFunction(addr(0x46F030), 'uchar', ['pointer', 'pointer', 'pointer']);
    const r = fn(lastDecisionObj, lastImageUrlPtr, lastImageMd5Ptr);
    console.log(`[forceOpen:${where}] sub_14046F030 -> ${r}`);
  } catch (e) {
    console.log(`[forceOpen:${where}] call failed: ${e}`);
  }
}

try {
  const getSystemMetrics = DebugSymbol.getFunctionByName('GetSystemMetrics');
  Interceptor.attach(getSystemMetrics, {
    onEnter(args) {
      this.index = args[0].toInt32();
    },
    onLeave(retval) {
      if (!force.enabled) return;
      if (this.index === 80) {
        console.log(`[GetSystemMetrics] original SM_CMONITORS=${retval.toInt32()} -> forced ${force.fakeMonitorCount}`);
        retval.replace(ptr(force.fakeMonitorCount));
      }
    }
  });
} catch (e) {
  console.log(`[!] skip GetSystemMetrics hook: ${e}`);
}

hook('sub_140BD1340_getOsClass', 0xBD1340, {
  onLeave(retval) {
    if (!force.enabled) return;
    const before = retval.toInt32();
    retval.replace(ptr(force.fakeOsClass));
    console.log(`[sub_140BD1340] osClass ${before} -> ${force.fakeOsClass}`);
  }
});

hook('sub_140BD1510_getWinBuild', 0xBD1510, {
  onEnter(args) {
    this.outBuild = args[0];
  },
  onLeave(retval) {
    if (!force.enabled) return;
    try {
      this.outBuild.writeU32(force.fakeBuild);
    } catch (_) {}
    retval.replace(ptr(1));
    console.log(`[sub_140BD1510] forced ok=1 build=${force.fakeBuild}`);
  }
});

hook('sub_14046F030_showPrivacyImage', 0x46F030, {
  onEnter(args) {
    this.execObj = args[0];
    this.urlPtr = args[1];
    this.md5Ptr = args[2];

    console.log(`\n[sub_14046F030] enter`);
    console.log(`[sub_14046F030] execObj=${this.execObj}`);
    console.log(`[sub_14046F030] imageUrlArg="${readStdString(this.urlPtr)}"`);
    console.log(`[sub_14046F030] imageMd5Arg="${readStdString(this.md5Ptr)}"`);
  },
  onLeave(retval) {
    const before = retval.toInt32();
    if (force.enabled && force.forceShowImageSuccess && before === 0) {
      retval.replace(ptr(1));
      console.log(`[sub_14046F030] forced return ${before} -> 1`);
      return;
    }
    console.log(`[sub_14046F030] showImageResult=${before}`);
  }
});

hook('sub_140688D40_checkForbiddenMonitor', 0x688D40, {
  onLeave(retval) {
    console.log(`[sub_140688D40] forbiddenMonitorResult=${retval.toInt32()}`);
  }
});

hook('sub_140681A10_initCRTCClientWork', 0x681A10, {
  onEnter(args) {
    this.obj = args[0];
  },
  onLeave() {
    lastRtcClientWork = this.obj;
    lastDecisionObj = this.obj;
    lastImageUrlPtr = this.obj.add(0x268);
    lastImageMd5Ptr = this.obj.add(0x288);
    seedDecisionObject(this.obj, 'CRTCClientWork.init');
    callDecision(0x684000, this.obj, 1, lastImageUrlPtr, lastImageMd5Ptr, 'CRTCClientWork.init');
  }
});

hook('sub_14068ADF0_initCScreenUpdater', 0x68ADF0, {
  onEnter(args) {
    this.obj = args[0];
  },
  onLeave() {
    lastScreenUpdater = this.obj;
    lastDecisionObj = this.obj;
    lastImageUrlPtr = this.obj.add(0x268);
    lastImageMd5Ptr = this.obj.add(0x288);
    seedDecisionObject(this.obj, 'CScreenUpdater.init');
    callDecision(0x68C470, this.obj, 1, lastImageUrlPtr, lastImageMd5Ptr, 'CScreenUpdater.init');
  }
});

hook('sub_140684000_decidePrivacy_CRTCClientWork', 0x684000, {
  onEnter(args) {
    this.obj = args[0];
    this.urlPtr = args[2];
    this.md5Ptr = args[3];
    this.originalRequestedState = args[1].toInt32();

    lastDecisionObj = this.obj;
    lastRtcClientWork = this.obj;
    lastImageUrlPtr = this.urlPtr;
    lastImageMd5Ptr = this.md5Ptr;

    console.log('\n========== sub_140684000 ==========');
    console.log(`[sub_140684000] requestedState=${this.originalRequestedState} (${describeState(this.originalRequestedState)})`);
    console.log(`[sub_140684000] requestedImageUrl="${readStdString(this.urlPtr)}"`);
    console.log(`[sub_140684000] requestedImageMd5="${readStdString(this.md5Ptr)}"`);
    dumpPrivacyObject('sub_140684000.before', this.obj);

    if (force.enabled) {
      seedDecisionObject(this.obj, 'CRTCClientWork.decision');
      args[1] = ptr(1);
      args[2] = this.obj.add(0x268);
      args[3] = this.obj.add(0x288);
      this.forced = true;
      console.log('[sub_140684000] forced requestedState -> 1 and replaced URL/MD5 args');
    }
  },
  onLeave(retval) {
    dumpPrivacyObject('sub_140684000.after', this.obj);
    console.log(`[sub_140684000] finalReturn=${retval.toInt32()}`);
    console.log('===================================\n');
  }
});

hook('sub_14068C470_decidePrivacy_CScreenUpdater', 0x68C470, {
  onEnter(args) {
    this.obj = args[0];
    this.urlPtr = args[2];
    this.md5Ptr = args[3];
    this.originalRequestedState = args[1].toInt32();

    lastDecisionObj = this.obj;
    lastScreenUpdater = this.obj;
    lastImageUrlPtr = this.urlPtr;
    lastImageMd5Ptr = this.md5Ptr;

    console.log('\n========== sub_14068C470 ==========');
    console.log(`[sub_14068C470] requestedState=${this.originalRequestedState} (${describeState(this.originalRequestedState)})`);
    console.log(`[sub_14068C470] requestedImageUrl="${readStdString(this.urlPtr)}"`);
    console.log(`[sub_14068C470] requestedImageMd5="${readStdString(this.md5Ptr)}"`);
    dumpPrivacyObject('sub_14068C470.before', this.obj);

    if (force.enabled) {
      seedDecisionObject(this.obj, 'CScreenUpdater.decision');
      args[1] = ptr(1);
      args[2] = this.obj.add(0x268);
      args[3] = this.obj.add(0x288);
      this.forced = true;
      console.log('[sub_14068C470] forced requestedState -> 1 and replaced URL/MD5 args');
    }
  },
  onLeave(retval) {
    dumpPrivacyObject('sub_14068C470.after', this.obj);
    console.log(`[sub_14068C470] finalReturn=${retval.toInt32()}`);
    console.log('===================================\n');
  }
});

hook('sub_1405F27F0_localSessionTimer', 0x5F27F0, {
  onEnter(args) {
    this.localSession = args[0];
    this.event = args[1];
    lastLocalSession = this.localSession;

    let eventType = null;
    try { eventType = this.event.add(8).readU32(); } catch (_) {}

    console.log(`\n[sub_1405F27F0] enter eventType=${eventType}`);
    try {
      console.log(`[sub_1405F27F0.before] privacy_screen(+672)=${this.localSession.add(0x2A0).readU32()} image_url(+944)="${readStdString(this.localSession.add(0x3B0))}" image_md5(+976)="${readStdString(this.localSession.add(0x3D0))}" screen_updater(+320)=${this.localSession.add(0x140).readPointer()}`);
      seedLocalSession(this.localSession, `event${eventType}`);
      console.log(`[sub_1405F27F0.after] privacy_screen(+672)=${this.localSession.add(0x2A0).readU32()} image_url(+944)="${readStdString(this.localSession.add(0x3B0))}" image_md5(+976)="${readStdString(this.localSession.add(0x3D0))}" screen_updater(+320)=${this.localSession.add(0x140).readPointer()}`);
    } catch (e) {
      console.log(`[sub_1405F27F0] local read failed: ${e}`);
    }
  },
  onLeave() {
    if (!force.enabled) return;
    try {
      const updater = this.localSession.add(0x140).readPointer();
      if (!updater.isNull()) {
        lastScreenUpdater = updater;
        lastDecisionObj = updater;
        lastImageUrlPtr = updater.add(0x268);
        lastImageMd5Ptr = updater.add(0x288);
        seedDecisionObject(updater, 'timer.screenUpdater');
        callDecision(0x68C470, updater, 1, lastImageUrlPtr, lastImageMd5Ptr, 'timer.screenUpdater');
      }
    } catch (e) {
      console.log(`[sub_1405F27F0.leave] failed: ${e}`);
    }
  }
});

hook('sub_1405EA7F0_sendClosePrivacy', 0x5EA7F0, {
  onEnter(args) {
    const localSession = args[0];
    console.log('\n[sub_1405EA7F0] enter');
    try {
      const privacyScreen = localSession.add(0x2A0).readU32();
      const blockInput = localSession.add(0x229).readU8();
      console.log(`[sub_1405EA7F0] privacyScreen(+672)=${privacyScreen} blockInput(+553)=${blockInput}`);
      if (force.enabled) {
        localSession.add(0x2A0).writeU32(1);
        console.log('[sub_1405EA7F0] suppress close by restoring privacyScreen=1');
      }
    } catch (e) {
      console.log(`[sub_1405EA7F0] read failed: ${e}`);
    }
  }
});

rpc.exports = {
  enable() {
    force.enabled = true;
    console.log('[rpc] force enabled');
  },
  disable() {
    force.enabled = false;
    console.log('[rpc] force disabled');
  },
  setshowsuccess(v) {
    force.forceShowImageSuccess = !!v;
    console.log(`[rpc] forceShowImageSuccess=${force.forceShowImageSuccess}`);
  },
  trigger() {
    if (!lastScreenUpdater.isNull()) {
      seedDecisionObject(lastScreenUpdater, 'rpc.screenUpdater');
      callDecision(0x68C470, lastScreenUpdater, 1, lastScreenUpdater.add(0x268), lastScreenUpdater.add(0x288), 'rpc.screenUpdater');
      return true;
    }
    if (!lastRtcClientWork.isNull()) {
      seedDecisionObject(lastRtcClientWork, 'rpc.rtcClientWork');
      callDecision(0x684000, lastRtcClientWork, 1, lastRtcClientWork.add(0x268), lastRtcClientWork.add(0x288), 'rpc.rtcClientWork');
      return true;
    }
    tryForceOpenFromDecision('rpc');
    return false;
  },
  status() {
    return {
      enabled: force.enabled,
      fakeMonitorCount: force.fakeMonitorCount,
      fakeOsClass: force.fakeOsClass,
      fakeBuild: force.fakeBuild,
      forceShowImageSuccess: force.forceShowImageSuccess,
      lastLocalSession: lastLocalSession.toString(),
      lastScreenUpdater: lastScreenUpdater.toString(),
      lastRtcClientWork: lastRtcClientWork.toString(),
      lastDecisionObj: lastDecisionObj.toString(),
      lastImageUrl: lastImageUrlPtr.isNull() ? null : readStdString(lastImageUrlPtr),
      lastImageMd5: lastImageMd5Ptr.isNull() ? null : readStdString(lastImageMd5Ptr)
    };
  }
};

console.log('[+] privacy force script loaded');
console.log('[+] strategy: seed local session + seed updater/work object + force decision state=1');
console.log('[+] rpc.exports: enable disable setshowsuccess trigger status');
