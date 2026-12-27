import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

export const GestureCanvas = GObject.registerClass(
    class _GestureCanvas extends Gtk.DrawingArea {
        constructor(options = {}) {
            const {
                size = 48,
                interactive = false,
                onStrokeChanged = null,
                points = [],
                placeholder = 'Draw here or record from touchpad',
            } = options;

            super({
                content_width: interactive ? 320 : size,
                content_height: interactive ? 220 : size,
                hexpand: interactive,
                vexpand: false,
                valign: Gtk.Align.CENTER,
            });

            this._interactive = interactive;
            this._onStrokeChanged = onStrokeChanged;
            this._points = Array.isArray(points) ? points.slice() : [];
            this._placeholder = placeholder;
            this._recordingState = false;
            this._drawingPoints = [];

            if (interactive) {
                const drag = new Gtk.GestureDrag();
                drag.connect('drag-begin', (_g, x, y) => {
                    this._drawingPoints = [this._toNorm(x, y)];
                    this._points = this._drawingPoints.slice();
                    this.queue_draw();
                });
                drag.connect('drag-update', (_g, offsetX, offsetY) => {
                    const [ok, startX, startY] = drag.get_start_point();
                    if (!ok)
                        return;
                    const pt = this._toNorm(startX + offsetX, startY + offsetY);
                    const last = this._drawingPoints[this._drawingPoints.length - 1];
                    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.012) {
                        this._drawingPoints.push(pt);
                        this._points = this._drawingPoints.slice();
                        this.queue_draw();
                    }
                });
                drag.connect('drag-end', () => {
                    if (this._drawingPoints.length >= 3) {
                        this._points = this._drawingPoints.slice();
                        if (this._onStrokeChanged)
                        this._onStrokeChanged(this._points);
                        this.queue_draw();
                    }
                    this._drawingPoints = [];
                });
                this.add_controller(drag);
            }

            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setPoints(points) {
            this._points = Array.isArray(points) ? points.slice() : [];
            this.queue_draw();
        }

        getPoints() {
            return this._points.slice();
        }

        setRecording(isRecording) {
            this._recordingState = Boolean(isRecording);
            this.queue_draw();
        }

        _toNorm(x, y) {
            const w = Math.max(1, this.get_width());
            const h = Math.max(1, this.get_height());
            return [
                Math.max(0, Math.min(1, x / w)),
                Math.max(0, Math.min(1, y / h)),
            ];
        }

        _draw(cr, width, height) {
            const r = this._interactive ? 12 : 8;
            cr.newSubPath();
            cr.arc(width - r, r, r, -Math.PI / 2, 0);
            cr.arc(width - r, height - r, r, 0, Math.PI / 2);
            cr.arc(r, height - r, r, Math.PI / 2, Math.PI);
            cr.arc(r, r, r, Math.PI, 3 * Math.PI / 2);
            cr.closePath();

            if (this._recordingState)
                cr.setSourceRGBA(0.20, 0.45, 0.85, 0.16);
            else
                cr.setSourceRGBA(0.16, 0.17, 0.20, this._interactive ? 0.88 : 0.72);
            cr.fillPreserve();

            cr.setSourceRGBA(
                this._recordingState ? 0.35 : 1.0,
                this._recordingState ? 0.72 : 1.0,
                this._recordingState ? 1.0 : 1.0,
                this._recordingState ? 0.90 : 0.18
            );
            cr.setLineWidth(this._recordingState ? 2.2 : 1.2);
            cr.stroke();

            const pts = this._points;
            if (!pts || pts.length < 2) {
                if (this._interactive) {
                    cr.setSourceRGBA(1, 1, 1, 0.45);
                    cr.setFontSize(12);
                    const msg = this._recordingState
                        ? 'Draw a single-finger stroke on your touchpad now...'
                        : this._placeholder;
                    const ext = cr.textExtents(msg);
                    cr.moveTo((width - ext.width) / 2, (height + ext.height) / 2);
                    cr.showText(msg);
                }
                return;
            }

            const margin = this._interactive ? 18 : 6;
            const spanW = Math.max(8, width - margin * 2);
            const spanH = Math.max(8, height - margin * 2);
            const toPx = ([x, y]) => [margin + x * spanW, margin + y * spanH];

            cr.setLineCap(1);
            cr.setLineJoin(1);
            cr.setLineWidth(this._interactive ? 4.0 : 2.6);
            cr.setSourceRGBA(0.38, 0.76, 1.0, 0.95);

            const [sx, sy] = toPx(pts[0]);
            cr.moveTo(sx, sy);
            for (let i = 1; i < pts.length; i++) {
                const [px, py] = toPx(pts[i]);
                cr.lineTo(px, py);
            }
            cr.stroke();

            cr.setSourceRGBA(0.28, 0.90, 0.56, 1.0);
            cr.arc(sx, sy, this._interactive ? 5.5 : 3.2, 0, Math.PI * 2);
            cr.fill();

            const [ex, ey] = toPx(pts[pts.length - 1]);
            const prevIdx = Math.max(0, pts.length - 4);
            const [bx, by] = toPx(pts[prevIdx]);
            const angle = Math.atan2(ey - by, ex - bx);
            const headLen = this._interactive ? 12 : 6.5;

            cr.setSourceRGBA(1.0, 0.56, 0.30, 1.0);
            cr.moveTo(ex, ey);
            cr.lineTo(ex - headLen * Math.cos(angle - 0.5), ey - headLen * Math.sin(angle - 0.5));
            cr.lineTo(ex - headLen * Math.cos(angle + 0.5), ey - headLen * Math.sin(angle + 0.5));
            cr.closePath();
            cr.fill();
        }
    });
