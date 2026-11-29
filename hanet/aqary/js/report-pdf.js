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
                    return h2i.toCanvas(el, opts).catch(function (err) {
                        // Report and carry on: draw this strip again with every picture blanked
                        // (same size, so the layout and the page cuts do not move)
                        issues.push('تعذر رسم بعض الصور في الجزء ' + (strips.length + 1) + ' — أُكمل الملف بدونها');
                        if (window.console) console.warn('ReportPdf strip retry:', err);
                        var restore = patchBrokenImages(el, true);
                        return h2i.toCanvas(el, opts).finally(restore);
                    }).then(function (c) { strips.push({ y: y0, h: h, canvas: c }); });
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
            undo.push([img, src, img.style.width, img.style.height, img.getAttribute('srcset')]);
            img.style.width = r.width + 'px';
            img.style.height = r.height + 'px';
            img.removeAttribute('srcset');
            img.setAttribute('src', BLANK);
        });
        return function () {
            undo.forEach(function (u) {
                if (u[1] === null) u[0].removeAttribute('src'); else u[0].setAttribute('src', u[1]);
                if (u[4] !== null) u[0].setAttribute('srcset', u[4]);
                u[0].style.width = u[2];
                u[0].style.height = u[3];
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

    function sectionBox(table, section) {
        if (!section || !section.getClientRects().length) return null;
        var t = table.getBoundingClientRect().top, r = section.getBoundingClientRect();
        if (r.height < 1) return null;
        return { top: r.top - t, bottom: r.bottom - t, height: r.height };
    }

    function generate(opts) {
        var table = document.getElementById('main_report_data');
        if (!table) return Promise.reject(new Error('main_report_data not found'));
        return imagesSettled(table, 3000).then(function () {
            try {
                return generateNow(opts || {}, table);
            } catch (e) {
                return Promise.reject(e);   // setup error: report it like any other failure
            }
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
        var restoreImages = function () {}, restoreComments = function () {};
        // Put the page back as it was (each step on its own, so one failure does not skip the rest)
        var cleanup = function () {
            try { restoreImages(); } catch (e) { if (window.console) console.warn('ReportPdf restore images:', e); }
            try { restoreComments(); } catch (e) { if (window.console) console.warn('ReportPdf restore comments:', e); }
            try { hideStyle.remove(); } catch (e) { /* already gone */ }
            try { if (wasEditable) editable.contentEditable = 'true'; } catch (e) { /* ignore */ }
        };
        var cssW, cssH, head, foot, bodyTop, bodyBottom;
        try {
            restoreImages = patchBrokenImages(table, false, issues);
            restoreComments = removeComments(table);
            cssW = table.getBoundingClientRect().width;
            cssH = table.scrollHeight;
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
