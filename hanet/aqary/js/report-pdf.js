/**
 * Client-side PDF of a report page (report_header.hnt).
 *
 * The report table #main_report_data has three parts:
 *   THEAD = letterhead, TBODY = report content, TFOOT = address footer.
 * The table is drawn once to a canvas (html-to-image), then cut into A4 pages:
 * every page gets the letterhead at the top, the footer and "صفحة x من y" at the bottom,
 * and a slice of the content in between, cut between rows/cards (never through one).
 * The PDF is built with jsPDF in the browser; nothing is sent to the server.
 * Pages are pictures of the report (text is not selectable).
 *
 * Libraries are local copies, loaded only when the button is pressed:
 *   js/html-to-image-1.11.11.min.js, js/jspdf-2.5.1.umd.min.js
 *
 * Usage: ReportPdf.generate({ title: 'اسم التقرير' }) -> Promise
 */
(function (window, document) {
    'use strict';

    var BASE = (function () {
        var s = document.currentScript && document.currentScript.src;
        return s ? s.replace(/\/[^\/]*$/, '/') : '/aqary/js/';
    })();

    var A4 = { w: 210, h: 297 };   // mm
    var MARGIN = 10;               // mm, white margin around every page
    var GAP = 3;                   // mm between header / content / footer
    var PAGE_NO_H = 6;             // mm for "صفحة x من y"
    var STRIP_TIMEOUT = 90000;     // ms for drawing one strip (slow machine, many pictures)

    function loadScript(src, globalName) {
        if (window[globalName]) return Promise.resolve(window[globalName]);
        return new Promise(function (resolve, reject) {
            var el = document.createElement('script');
            el.src = src;
            el.onload = function () { window[globalName] ? resolve(window[globalName]) : reject(new Error(globalName + ' not loaded')); };
            el.onerror = function () { reject(new Error('Cannot load ' + src)); };
            document.head.appendChild(el);
        });
    }

    function libs() {
        return Promise.all([
            loadScript(BASE + 'html-to-image-1.11.11.min.js', 'htmlToImage'),
            loadScript(BASE + 'jspdf-2.5.1.umd.min.js', 'jspdf')
        ]);
    }

    /**
     * Draw an element to pictures at full sharpness.
     * Browsers cap a canvas at 16384px, so tall reports are drawn in strips
     * (the element is shifted up inside a fixed-height frame for each strip).
     * Returns { cssW, cssH, ratio, crop(y0, y1) -> canvas } with y in CSS px of the element.
     */
    function capture(el, h2i, cssW, cssH, issues) {
        issues = issues || [];
        var MAX = 16000;
        var ratio = Math.min(2, Math.max(1, 1600 / cssW), MAX / cssW);
        var stripCss = Math.floor(MAX / ratio);
        var strips = [];
        var chain = Promise.resolve();
        for (var y = 0; y < cssH; y += stripCss) {
            (function (y0) {
                var h = Math.min(stripCss, cssH - y0);
                var opts = {
                    backgroundColor: '#ffffff',
                    pixelRatio: ratio,
                    imagePlaceholder: BLANK,   // CSS background images that fail to download
                    width: Math.ceil(cssW),
                    height: Math.ceil(h),
                    // html-to-image applies width/height as CSS size (content-box adds padding, cut on the right)
                    // and copies computed margins (a centred element shifts): restore the real size, margin 0
                    style: { margin: '0', boxSizing: 'border-box', width: cssW + 'px', height: cssH + 'px', maxWidth: 'none',
                             transform: y0 ? 'translateY(-' + y0 + 'px)' : 'none', transformOrigin: 'top left' }
                };
                chain = chain.then(function () {
                    return withTimeout(h2i.toCanvas(el, opts), STRIP_TIMEOUT, 'Drawing').catch(function (err) {
                        // Report and carry on: draw this strip again with every picture blanked
                        // (same size, so the layout and the page cuts do not move)
                        issues.push('تعذر رسم بعض الصور في الجزء ' + (strips.length + 1) + ' — أُكمل الملف بدونها');
                        if (window.console) console.warn('ReportPdf strip retry:', asError(err, el));
                        var restore = patchBrokenImages(el, true);
                        return withTimeout(h2i.toCanvas(el, opts), STRIP_TIMEOUT, 'Drawing').then(function (c) {
                            restore();
                            return c;
                        }, function (err2) {
                            var e = asError(err2, el);   // diagnose while the pictures are still blanked
                            restore();
                            throw e;
                        });
                    }).then(function (c) {
                        if (!c || !c.width || !c.height) throw new Error('Drawing returned an empty picture');
                        strips.push({ y: y0, h: h, canvas: c });
                    });
                });
            })(y);
        }
        return chain.then(function () {
            return {
                cssW: cssW, cssH: cssH, ratio: ratio, issues: issues,
                crop: function (y0, y1) {
                    var c = document.createElement('canvas');
                    c.width = Math.round(Math.ceil(cssW) * ratio);
                    c.height = Math.max(1, Math.round((y1 - y0) * ratio));
                    var ctx = c.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, c.width, c.height);
                    strips.forEach(function (s) {
                        var a = Math.max(y0, s.y), b = Math.min(y1, s.y + s.h);
                        if (b <= a) return;
                        var sy = Math.round((a - s.y) * ratio), sh = Math.round((b - a) * ratio);
                        sh = Math.min(sh, s.canvas.height - sy);
                        if (sh <= 0) return;
                        ctx.drawImage(s.canvas, 0, sy, s.canvas.width, sh, 0, Math.round((a - y0) * ratio), s.canvas.width, sh);
                    });
                    return c;
                }
            };
        });
    }

    // "صفحة x من y" drawn by the browser so the Arabic letters join (jsPDF fonts cannot shape Arabic)
    function pageNumberImage(i, n, widthPx) {
        var c = document.createElement('canvas');
        c.width = widthPx;
        c.height = Math.round(widthPx * PAGE_NO_H / (A4.w - MARGIN * 2));
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = '#5f6b77';
        ctx.font = Math.round(c.height * 0.55) + 'px Tahoma, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.direction = 'rtl';
        ctx.fillText('صفحة ' + i + ' من ' + n, c.width / 2, c.height / 2);
        return c;
    }

    // Content positions (relative to the table top) where a page may end
    function cutPoints(table, from, to) {
        var top = table.getBoundingClientRect().top, pts = [];
        var body = table.tBodies[0] || table;
        body.querySelectorAll('tr, .card, .mh-period, .mh-card, .un-card, .as-card, .row > [class*="col-"], p')   /* no headings: they stay with what follows */.forEach(function (n) {
            if (n.closest('.screenonly, .np')) return;
            var box = n.parentElement && n.parentElement.closest('.card, .mh-period, .mh-card, .un-card, .as-card');
            if (box && table.contains(box)) return;   // never cut inside a card
            var b = n.getBoundingClientRect().bottom - top;
            if (b > from && b <= to) pts.push(b);
        });
        return pts.sort(function (a, b) { return a - b; });
    }

    var BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    /**
     * Broken images (404 stamp/signature files, empty src) make the drawing fail.
     * Swap them for a transparent pixel at their current size (layout does not move)
     * while drawing. Returns a function that puts them back.
     */
    // Wait until every image in root has loaded or failed (max ms), so broken ones can be told apart
    function imagesSettled(root, ms) {
        var pending = Array.prototype.filter.call(root.querySelectorAll('img'), function (img) {
            var src = img.getAttribute('src');
            return src && src.trim() && !img.complete;
        });
        if (!pending.length) return Promise.resolve();
        return Promise.race([
            Promise.all(pending.map(function (img) {
                return new Promise(function (done) {
                    img.addEventListener('load', done, { once: true });
                    img.addEventListener('error', done, { once: true });
                });
            })),
            new Promise(function (done) { setTimeout(done, ms || 3000); })
        ]);
    }

    function patchBrokenImages(root, all, issues) {
        var undo = [];
        root.querySelectorAll('img').forEach(function (img) {
            var src = img.getAttribute('src');
            if (src === BLANK) return;
            // still loading after imagesSettled() timed out counts as broken too
            var broken = !src || !src.trim() || img.naturalWidth === 0;
            if (!broken && !all) return;
            if (issues && broken && src && src.trim()) {
                issues.push('تعذر تحميل صورة: ' + decodeURIComponent(src.split('?')[0].split('/').pop() || src));
            }
            var r = img.getBoundingClientRect();
            // keep the exact attributes (style may be missing, srcset may be missing) to put back
            undo.push([img, src, img.getAttribute('style'), img.getAttribute('srcset')]);
            img.style.width = r.width + 'px';
            img.style.height = r.height + 'px';
            img.removeAttribute('srcset');
            img.setAttribute('src', BLANK);
        });
        return function () {
            undo.forEach(function (u) {
                try {
                    if (u[1] === null) u[0].removeAttribute('src'); else u[0].setAttribute('src', u[1]);
                    if (u[3] !== null) u[0].setAttribute('srcset', u[3]);
                    if (u[2] === null) u[0].removeAttribute('style'); else u[0].setAttribute('style', u[2]);
                } catch (e) { /* image removed meanwhile */ }
            });
        };
    }

    /**
     * HTML comments are drawn through XML (SVG foreignObject), where "--" inside a comment
     * is an error and the whole drawing fails (e.g. "<!-- ------ جافا سكربت ------ -->").
     * Comments are never shown, so take them out while drawing. Returns a function that puts them back.
     */
    function removeComments(root) {
        var undo = [];
        try {
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT), list = [], n;
            while ((n = walker.nextNode())) list.push(n);
            list.forEach(function (c) {
                try { undo.push([c, c.parentNode, c.nextSibling]); c.parentNode.removeChild(c); } catch (e) { undo.pop(); }
            });
        } catch (e) {
            if (window.console) console.warn('ReportPdf removeComments:', e);
        }
        return function () {
            for (var i = undo.length - 1; i >= 0; i--) {
                try { undo[i][1].insertBefore(undo[i][0], undo[i][2]); } catch (e) { /* node moved meanwhile */ }
            }
        };
    }

    /**
     * The drawing goes through XML (SVG foreignObject). HTML accepts things XML does not, and
     * any one of them makes the whole drawing fail ("[object Event]"). Typical sources are
     * user-edited templates and text pasted from Word:
     *   - stray attribute names, e.g. a non-breaking space inside a tag: <table border="0"  align>
     *     or a quote: <td width=10">; Word attributes with an undeclared prefix (o:spid, v:shape)
     *   - elements with a prefix or invalid name: <o:p>, <st1:place>, <w:sdt>
     *   - control characters (U+0000-U+001F except tab/newline) or lone surrogates in text or values
     * Fix them on the live page while drawing (nothing visible changes) and return a function
     * that puts everything back exactly.
     */
    var NAME_START = 'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
    var XML_NAME = new RegExp('^[' + NAME_START + '][' + NAME_START + '\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$');
    var BAD_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    var HTML_NS = 'http://www.w3.org/1999/xhtml';

    function cleanChars(s) {
        if (!BAD_CHARS.test(s)) return s;
        var out = '';
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {   // keep a surrogate only as a full pair
                var d = s.charCodeAt(i + 1);
                if (d >= 0xDC00 && d <= 0xDFFF) { out += s[i] + s[i + 1]; i++; }
                continue;
            }
            if (c >= 0xDC00 && c <= 0xDFFF) continue;
            if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0xFFFE || c === 0xFFFF) { out += ' '; continue; }
            out += s[i];
        }
        return out;
    }

    function xmlSafe(root) {
        var undo = [];   // functions, run in reverse order
        try {
            // 1. Elements with names XML cannot take (only HTML ones; SVG/MathML keep their namespaces)
            var renamed = [];
            root.querySelectorAll('*').forEach(function (el) {
                if (el.namespaceURI !== HTML_NS) return;
                if (el.localName.indexOf(':') === -1 && XML_NAME.test(el.localName)) return;
                renamed.push(el);
            });
            renamed.reverse().forEach(function (el) {   // innermost first, so nested ones stay in place
                try {
                    var rep = document.createElement('span');
                    var css = window.getComputedStyle(el);
                    rep.style.display = css.display;
                    for (var i = 0; i < el.attributes.length; i++) {
                        var a = el.attributes[i];
                        if (a.name.indexOf(':') === -1 && XML_NAME.test(a.name)) rep.setAttribute(a.name, a.value);
                    }
                    if (el.getAttribute('style')) rep.style.cssText = el.getAttribute('style') + ';display:' + css.display;
                    var parent = el.parentNode;
                    while (el.firstChild) rep.appendChild(el.firstChild);
                    parent.replaceChild(rep, el);
                    undo.push(function () {
                        while (rep.firstChild) el.appendChild(rep.firstChild);
                        if (rep.parentNode) rep.parentNode.replaceChild(el, rep);
                    });
                } catch (e) { if (window.console) console.warn('ReportPdf xmlSafe element:', e); }
            });

            // 2. Attributes: invalid names are removed, invalid characters in values are blanked
            root.querySelectorAll('*').forEach(function (el) {
                var list = Array.prototype.slice.call(el.attributes);
                var removedAny = false;
                list.forEach(function (a) {
                    try {
                        var badName = a.namespaceURI === null && (a.name.indexOf(':') !== -1 || !XML_NAME.test(a.name));
                        if (badName) {
                            el.removeAttributeNode(a);
                            removedAny = true;
                            return;
                        }
                        var v = cleanChars(a.value);
                        if (v !== a.value) {
                            var old = a.value;
                            a.value = v;
                            undo.push(function () { a.value = old; });
                        }
                    } catch (e) { if (window.console) console.warn('ReportPdf xmlSafe attribute:', e); }
                });
                if (removedAny) {
                    // Put the same attribute objects back in their original order
                    undo.push(function () {
                        Array.prototype.slice.call(el.attributes).forEach(function (a) { el.removeAttributeNode(a); });
                        list.forEach(function (a) { try { el.setAttributeNode(a); } catch (e) { /* ignore */ } });
                    });
                }
            });

            // 3. Text: control characters become spaces, lone surrogates are dropped
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), n;
            while ((n = walker.nextNode())) {
                var t = cleanChars(n.data);
                if (t !== n.data) {
                    (function (node, old) {
                        node.data = t;
                        undo.push(function () { node.data = old; });
                    })(n, n.data);
                }
            }
        } catch (e) {
            if (window.console) console.warn('ReportPdf xmlSafe:', e);
        }
        return function () {
            for (var i = undo.length - 1; i >= 0; i--) {
                try { undo[i](); } catch (e) { /* node moved meanwhile */ }
            }
        };
    }

    // When a drawing still fails, find out why: the same XML the drawing uses, parsed
    function xmlProblem(el) {
        try {
            var x = new XMLSerializer().serializeToString(el);
            var d = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject>' + x + '</foreignObject></svg>', 'image/svg+xml');
            var pe = d.getElementsByTagName('parsererror')[0];
            if (!pe) return '';
            var msg = (pe.textContent || '').replace(/\s+/g, ' ').trim();
            var m = /line (\d+) at column (\d+)/.exec(msg);
            if (m) {
                var line = ('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject>' + x).split('\n')[+m[1] - 1] || '';
                msg += ' :: ' + line.substr(Math.max(0, +m[2] - 60), 120).trim();
            }
            return msg.slice(0, 400);
        } catch (e) { return ''; }
    }

    // html-to-image rejects with a DOM Event when its SVG picture cannot load: turn it into an Error
    function asError(err, el) {
        if (err instanceof Error) return err;
        var why = el ? xmlProblem(el) : '';
        var e = new Error('Drawing the report failed' + (why ? ' (invalid XML: ' + why + ')' : (err && err.type ? ' (' + err.type + ')' : '')));
        e.original = err;
        return e;
    }

    // Reject a promise that does not settle in ms (a picture that never loads must not hang the button)
    function withTimeout(p, ms, what) {
        return new Promise(function (resolve, reject) {
            var t = setTimeout(function () { reject(new Error(what + ' timed out after ' + Math.round(ms / 1000) + 's')); }, ms);
            p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
        });
    }

    function sectionBox(table, section) {
        if (!section || !section.getClientRects().length) return null;
        var t = table.getBoundingClientRect().top, r = section.getBoundingClientRect();
        if (r.height < 1) return null;
        return { top: r.top - t, bottom: r.bottom - t, height: r.height };
    }

    // One drawing at a time: each one changes the page briefly and puts it back,
    // so two at once (PDF + share pressed together) must not overlap
    var queue = Promise.resolve();
    function generate(opts) {
        var run = queue.then(function () { return generateOne(opts); });
        queue = run.catch(function () { /* next job runs anyway */ });
        return run;
    }

    function generateOne(opts) {
        var table = document.getElementById('main_report_data');
        if (!table) return Promise.reject(new Error('main_report_data not found'));
        return imagesSettled(table, 3000).then(function () {
            try {
                return generateNow(opts || {}, table);
            } catch (e) {
                return Promise.reject(e);   // setup error: report it like any other failure
            }
        }).catch(function (err) {
            throw asError(err);   // callers always get an Error with a readable message
        });
    }

    function generateNow(opts, table) {
        var editable = document.getElementById('myP');
        var wasEditable = editable && editable.contentEditable === 'true';
        if (wasEditable) editable.contentEditable = 'false';
        // Hide screen-only parts on the live page while measuring and drawing, so the
        // measured positions and the drawn picture have exactly the same layout
        var hideStyle = document.createElement('style');
        hideStyle.textContent = '#main_report_data .screenonly, #main_report_data .np { display: none !important; }';
        document.head.appendChild(hideStyle);
        var issues = [];   // problems reported to the user; the file is still made
        var restoreImages = function () {}, restoreComments = function () {}, restoreXml = function () {};
        // Put the page back as it was (each step on its own, so one failure does not skip the rest)
        var cleaned = false;
        var cleanup = function () {
            if (cleaned) return;
            cleaned = true;
            try { restoreXml(); } catch (e) { if (window.console) console.warn('ReportPdf restore markup:', e); }
            try { restoreImages(); } catch (e) { if (window.console) console.warn('ReportPdf restore images:', e); }
            try { restoreComments(); } catch (e) { if (window.console) console.warn('ReportPdf restore comments:', e); }
            try { hideStyle.remove(); } catch (e) { /* already gone */ }
            try { if (wasEditable) editable.contentEditable = 'true'; } catch (e) { /* ignore */ }
        };
        var cssW, cssH, head, foot, bodyTop, bodyBottom;
        try {
            restoreImages = patchBrokenImages(table, false, issues);
            restoreComments = removeComments(table);
            restoreXml = xmlSafe(table);
            cssW = table.getBoundingClientRect().width;
            cssH = table.scrollHeight;
            if (!(cssW >= 1) || !(cssH >= 1)) throw new Error('main_report_data has no size (hidden?)');
            head = sectionBox(table, table.tHead);
            foot = sectionBox(table, table.tFoot);
            bodyTop = head ? head.bottom : 0;
            bodyBottom = foot ? foot.top : cssH;
        } catch (e) {
            cleanup();
            throw e;
        }
        return libs().then(function (l) {
            return capture(table, l[0], cssW, cssH, issues).then(function (shot) { return { shot: shot, jsPDF: l[1].jsPDF }; });
        }).then(function (r) {
            var shot = r.shot;
            var contentW = A4.w - MARGIN * 2;          // mm
            var mmPerPx = contentW / cssW;            // css px -> mm
            var headMm = head ? head.height * mmPerPx : 0;
            var footMm = foot ? foot.height * mmPerPx : 0;
            var availMm = A4.h - MARGIN * 2 - PAGE_NO_H - (head ? headMm + GAP : 0) - (foot ? footMm + GAP : 0);
            if (availMm < 60) availMm = 60;            // very tall letterhead: keep room for content
            var availPx = availMm / mmPerPx;

            // Cut the content into pages
            var slices = [], start = bodyTop;
            var cuts = cutPoints(table, bodyTop, bodyBottom);
            while (start < bodyBottom - 2) {
                var end = Math.min(start + availPx, bodyBottom);
                if (end < bodyBottom) {
                    var fit = cuts.filter(function (p) { return p > start + availPx * 0.5 && p <= start + availPx; });
                    if (fit.length) end = fit[fit.length - 1];
                }
                slices.push([start, end]);
                start = end;
            }
            if (!slices.length) slices.push([bodyTop, Math.max(bodyTop + 1, bodyBottom)]);

            var title = (opts.title || document.title || 'report').replace(/[\\\/:*?"<>|]+/g, '_').trim() || 'report';

            // opts.format === 'images': the same A4 pages (letterhead, content, footer, page number),
            // each drawn to a PNG instead of a PDF page
            if (opts.format === 'images') {
                var headC = head ? shot.crop(head.top, head.bottom) : null;
                var footC = foot ? shot.crop(foot.top, foot.bottom) : null;
                var pxPerMm = Math.round(Math.ceil(cssW) * shot.ratio) / contentW;
                var mm = function (v) { return Math.round(v * pxPerMm); };
                return Promise.all(slices.map(function (s, i) {
                    var c = document.createElement('canvas');
                    c.width = mm(A4.w);
                    c.height = mm(A4.h);
                    var ctx = c.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, c.width, c.height);
                    var y = MARGIN;
                    if (headC) { ctx.drawImage(headC, mm(MARGIN), mm(y), mm(contentW), mm(headMm)); y += headMm + GAP; }
                    var body = shot.crop(s[0], s[1]);
                    ctx.drawImage(body, mm(MARGIN), mm(y), mm(contentW), mm((s[1] - s[0]) * mmPerPx));
                    var bottom = A4.h - MARGIN;
                    ctx.drawImage(pageNumberImage(i + 1, slices.length, mm(contentW)), mm(MARGIN), mm(bottom - PAGE_NO_H), mm(contentW), mm(PAGE_NO_H));
                    if (footC) ctx.drawImage(footC, mm(MARGIN), mm(bottom - PAGE_NO_H - footMm), mm(contentW), mm(footMm));
                    return new Promise(function (done) { c.toBlob(done, 'image/png'); }).then(function (blob) {
                        return { blob: blob, url: URL.createObjectURL(blob), name: title + (slices.length > 1 ? ' - ' + (i + 1) : '') + '.png' };
                    });
                })).then(function (images) {
                    return { images: images, pages: slices.length, issues: issues, name: title };
                });
            }

            var headImg = head ? shot.crop(head.top, head.bottom).toDataURL('image/jpeg', 0.88) : null;
            var footImg = foot ? shot.crop(foot.top, foot.bottom).toDataURL('image/jpeg', 0.88) : null;

            var pdf = new r.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
            slices.forEach(function (s, i) {
                if (i > 0) pdf.addPage();
                var y = MARGIN;
                if (headImg) {
                    pdf.addImage(headImg, 'JPEG', MARGIN, y, contentW, headMm, 'rpt-head', 'FAST');
                    y += headMm + GAP;
                }
                var sliceMm = (s[1] - s[0]) * mmPerPx;
                pdf.addImage(shot.crop(s[0], s[1]).toDataURL('image/jpeg', 0.85), 'JPEG', MARGIN, y, contentW, sliceMm, undefined, 'FAST');

                var bottom = A4.h - MARGIN;
                pdf.addImage(pageNumberImage(i + 1, slices.length, 800).toDataURL('image/png'), 'PNG', MARGIN, bottom - PAGE_NO_H, contentW, PAGE_NO_H);
                if (footImg) {
                    pdf.addImage(footImg, 'JPEG', MARGIN, bottom - PAGE_NO_H - footMm, contentW, footMm, 'rpt-foot', 'FAST');
                }
            });

            pdf.setProperties({ title: title });
            return { pdf: pdf, name: title + '.pdf', pages: slices.length, issues: issues };
        }).finally(cleanup);
    }

    /**
     * Phones (HTTPS): native share sheet with the PDF.
     * Plain http: show it in the tab opened at click time (win) - Chrome warns about
     * downloads over http, while its PDF viewer can print / save without a warning.
     * Otherwise: download.
     */
    function deliver(result, win) {
        var blob = result.pdf.output('blob');
        var file;
        try { file = new File([blob], result.name, { type: 'application/pdf' }); } catch (e) { file = null; }
        if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
            if (win) win.close();
            return navigator.share({ files: [file], title: result.name }).catch(function (err) {
                if (!err || err.name !== 'AbortError') result.pdf.save(result.name);
            });
        }
        if (win && !win.closed) {
            win.location.href = URL.createObjectURL(blob);
            return Promise.resolve();
        }
        result.pdf.save(result.name);
        return Promise.resolve();
    }


    // generate({format: 'images'}) gives the same pages as PNG files (share window, report_header.hnt)
    window.ReportPdf = {
        generate: generate, deliver: deliver,
        capture: function (el, cssW, cssH, issues) { return loadScript(BASE + "html-to-image-1.11.11.min.js", "htmlToImage").then(function (h2i) { return capture(el, h2i, cssW, cssH, issues); }); },
        patchBrokenImages: patchBrokenImages,
        imagesSettled: imagesSettled,
        xmlSafe: xmlSafe,          // also used by tests: returns the restore function
        xmlProblem: xmlProblem,    // '' when the element serializes to valid XML
        // Short notice after the file was made, listing what went wrong (deduplicated)
        reportIssues: function (issues) {
            var list = (issues || []).filter(function (v, i, a) { return a.indexOf(v) === i; });
            if (!list.length) return;
            if (window.console) console.warn('ReportPdf issues:', list);
            var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
            var html = '<div style="text-align:right">تم إنشاء الملف مع الملاحظات التالية:<ul style="margin:.5rem 0 0;padding-right:1.2rem">' +
                list.slice(0, 8).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
                (list.length > 8 ? '<li>... و ' + (list.length - 8) + ' أخرى</li>' : '') + '</ul></div>';
            window.alert(html);
        }
    };
})(window, document);
