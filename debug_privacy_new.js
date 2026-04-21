'use strict';

const mainModule = Process.enumerateModules()[0];
const base = mainModule.base;

console.log(`[+] mainModule=${mainModule.name} base=${base}`);

function addr(off) {
  return base.add(off);
}

const OFF = {
  // new version
  getOsClass: 0xEE6270,
  getBuild: 0xEE6440,
  showImage: 0x5E0DC0,
  decideRtcClientWork: 0x842430,
  decideScreenUpdater: 0x84E020,
  localTimerDispatch: 0x7A5090,
  sendClosePrivacy: 0x79A450,
  sendStats: 0x7A5C60,
  forbiddenMonitor: 0x84A2E0,

  // object offsets - new version
  decisionCurrentMode: 0x22c,    // old 0x158 -> new 0x22c
  decisionImageUrl: 0x340,       // old 0x268 -> new 0x340
  decisionImageMd5: 0x360,       // old 0x288 -> new 0x360
  decisionDirtyFlag: 0x0b1,      // old 0x21 -> new 0xB1

  localPrivacy: 0x2ec,           // old 0x2A0 -> new 0x2EC
  localImageUrl: 0x400,          // old 0x3B0 -> new 0x400
  localImageMd5: 0x420,          // old 0x3D0 -> new 0x420
  localScreenUpdater: 0x158,     // old 0x140 -> new 0x158
  localBlockInput: 0x271         // old 0x229 -> new 0x271
};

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
    if (size === 0) return '';
    if (size > 0x10000) return `<bad-size:${size}>`;
    if (cap <= 0x0f) return p.readUtf8String(size);
    const buf = p.readPointer();
    if (buf.isNull()) return '<null>';
    return buf.readUtf8String(size);
  } catch (e) {
    return `<read-failed:${e}>`;
  }
}

function dumpDecisionObject(tag, p) {
  if (!p || p.isNull()) {
    console.log(`[${tag}] null`);
    return;
  }
  console.log(
    `[${tag}] obj=${p}` +
    ` currentMode=${safeReadU32(p.add(OFF.decisionCurrentMode))}` +
    ` dirtyFlag=${safeReadU8(p.add(OFF.decisionDirtyFlag))}` +
    ` imageUrl="${readStdString(p.add(OFF.decisionImageUrl))}"` +
    ` imageMd5="${readStdString(p.add(OFF.decisionImageMd5))}"`
  );
}

const force = {
  enabled: true,
  fakeMonitorCount: 2,
  fakeOsClass: 3,
  fakeBuild: 19045,
  fallbackImageUrl: 'a',
  fallbackImageMd5: 'b'
};

let lastScreenUpdater = ptr(0);
let lastLocalSession = ptr(0);

function seedLocalSession(session, reason) {
  if (!force.enabled || !session || session.isNull()) return;
  session.add(OFF.localPrivacy).writeU32(1);
  writeStdString(session.add(OFF.localImageUrl), force.fallbackImageUrl);
  writeStdString(session.add(OFF.localImageMd5), force.fallbackImageMd5);
  console.log(`[seedLocalSession:${reason}] privacy=${safeReadU32(session.add(OFF.localPrivacy))} url="${readStdString(session.add(OFF.localImageUrl))}" md5="${readStdString(session.add(OFF.localImageMd5))}"`);
}

function seedDecisionObject(obj, reason) {
  if (!force.enabled || !obj || obj.isNull()) return;
  obj.add(OFF.decisionCurrentMode).writeU32(0);
  obj.add(OFF.decisionDirtyFlag).writeU8(1);
  writeStdString(obj.add(OFF.decisionImageUrl), force.fallbackImageUrl);
  writeStdString(obj.add(OFF.decisionImageMd5), force.fallbackImageMd5);
  console.log(`[seedDecisionObject:${reason}] currentMode=${safeReadU32(obj.add(OFF.decisionCurrentMode))} url="${readStdString(obj.add(OFF.decisionImageUrl))}" md5="${readStdString(obj.add(OFF.decisionImageMd5))}"`);
}

function callDecision(obj, where) {
  if (!force.enabled || !obj || obj.isNull()) return;
  try {
    const fn = new NativeFunction(addr(OFF.decideScreenUpdater), 'uint', ['pointer', 'int', 'pointer', 'pointer']);
    const r = fn(obj, 1, obj.add(OFF.decisionImageUrl), obj.add(OFF.decisionImageMd5));
    console.log(`[callDecision:${where}] -> ${r} currentMode=${safeReadU32(obj.add(OFF.decisionCurrentMode))}`);
  } catch (e) {
    console.log(`[callDecision:${where}] failed: ${e}`);
  }
}

try {
  const gsm = DebugSymbol.getFunctionByName('GetSystemMetrics');
  Interceptor.attach(gsm, {
    onEnter(args) { this.index = args[0].toInt32(); },
    onLeave(retval) {
      if (force.enabled && this.index === 80) {
        console.log(`[GetSystemMetrics] ${retval.toInt32()} -> ${force.fakeMonitorCount}`);
        retval.replace(ptr(force.fakeMonitorCount));
      }
    }
  });
} catch (e) {
  console.log(`[!] GetSystemMetrics hook failed: ${e}`);
}

Interceptor.attach(addr(OFF.getOsClass), {
  onLeave(retval) {
    if (!force.enabled) return;
    const before = retval.toInt32();
    retval.replace(ptr(force.fakeOsClass));
    console.log(`[getOsClass] ${before} -> ${force.fakeOsClass}`);
  }
});

Interceptor.attach(addr(OFF.getBuild), {
  onEnter(args) { this.outBuild = args[0]; },
  onLeave(retval) {
    if (!force.enabled) return;
    try { this.outBuild.writeU32(force.fakeBuild); } catch (_) {}
    retval.replace(ptr(1));
    console.log(`[getBuild] forced ok=1 build=${force.fakeBuild}`);
  }
});

Interceptor.attach(addr(OFF.showImage), {
  onEnter(args) {
    console.log(`\n[showImage] execObj=${args[0]} url="${readStdString(args[1])}" md5="${readStdString(args[2])}"`);
  },
  onLeave(retval) {
    console.log(`[showImage] ret=${retval.toInt32()}`);
  }
});

Interceptor.attach(addr(OFF.decideScreenUpdater), {
  onEnter(args) {
    this.obj = args[0];
    lastScreenUpdater = this.obj;
    console.log(`\n[decideScreenUpdater] requestedState=${args[1].toInt32()}`);
    dumpDecisionObject('decide.before', this.obj);
    if (force.enabled) {
      seedDecisionObject(this.obj, 'decideScreenUpdater');
      args[1] = ptr(1);
      args[2] = this.obj.add(OFF.decisionImageUrl);
      args[3] = this.obj.add(OFF.decisionImageMd5);
    }
  },
  onLeave(retval) {
    dumpDecisionObject('decide.after', this.obj);
    console.log(`[decideScreenUpdater] ret=${retval.toInt32()}`);
  }
});

Interceptor.attach(addr(OFF.localTimerDispatch), {
  onEnter(args) {
    const session = args[0];
    const event = args[1];
    lastLocalSession = session;
    let eventType = null;
    try { eventType = event.add(8).readU32(); } catch (_) {}
    console.log(`\n[localTimerDispatch] eventType=${eventType}`);
    if (force.enabled) {
      seedLocalSession(session, `event${eventType}`);
      try {
        const updater = session.add(OFF.localScreenUpdater).readPointer();
        lastScreenUpdater = updater;
        console.log(`[localTimerDispatch] updater=${updater}`);
        if (updater && !updater.isNull()) {
          seedDecisionObject(updater, 'localTimerDispatch');
          callDecision(updater, 'localTimerDispatch');
        }
      } catch (e) {
        console.log(`[localTimerDispatch] updater read failed: ${e}`);
      }
    }
  }
});

Interceptor.attach(addr(OFF.sendClosePrivacy), {
  onEnter(args) {
    const session = args[0];
    console.log(`\n[sendClosePrivacy] session=${session}`);
    try {
      console.log(`[sendClosePrivacy] before privacy=${safeReadU32(session.add(OFF.localPrivacy))} blockInput=${safeReadU8(session.add(OFF.localBlockInput))}`);
      if (force.enabled) {
        session.add(OFF.localPrivacy).writeU32(1);
        session.add(OFF.localBlockInput).writeU8(0);
        console.log('[sendClosePrivacy] restored privacy=1 blockInput=0');
      }
    } catch (e) {
      console.log(`[sendClosePrivacy] failed: ${e}`);
    }
  }
});

console.log('[+] new-version privacy script loaded');
console.log('[+] hooks: getOsClass/getBuild/showImage/decideScreenUpdater/localTimerDispatch/sendClosePrivacy');
