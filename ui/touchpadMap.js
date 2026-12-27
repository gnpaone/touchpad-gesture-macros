import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import cairo from 'gi://cairo';

import { formatEdgeMapLabel } from '../shared/actions.js';

function _roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

export const TouchpadMapWidget = GObject.registerClass(
    class _TouchpadMapWidget extends Gtk.DrawingArea {
        constructor(edgeConfigs, aspectRatio = 1.55) {
            super({
                hexpand: true,
                content_height: 220,
                margin_top: 6,
                margin_bottom: 6,
            });
            this._edges = edgeConfigs;
            this._aspectRatio = Math.max(1.1, Math.min(2.4, aspectRatio || 1.55));
            this._finger = null; // { active, x, y, zone, slot, modifier }
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setEdgeConfigs(edgeConfigs) {
            this._edges = edgeConfigs;
            this.queue_draw();
        }

        setAspectRatio(ratio) {
            if (ratio && Number.isFinite(ratio)) {
                this._aspectRatio = Math.max(1.1, Math.min(2.4, ratio));
                this.queue_draw();
            }
        }

        setFingerState(pos) {
            this._finger = pos;
            this.queue_draw();
        }

        _draw(cr, width, height) {
            const pad = 12;
            const availW = Math.max(60, width - pad * 2);
            const availH = Math.max(60, height - pad * 2);

            let w = availW;
            let h = w / this._aspectRatio;
            if (h > availH) {
                h = availH;
                w = h * this._aspectRatio;
            }
            const ox = (width - w) / 2;
            const oy = (height - h) / 2;

            cr.save();
            _roundedRect(cr, ox, oy, w, h, 14);
            cr.setSourceRGBA(0.14, 0.15, 0.18, 0.94);
            cr.fillPreserve();
            cr.clip();
            cr.setSourceRGBA(1, 1, 1, 0.04);
            cr.setLineWidth(1);
            for (let i = 1; i < 6; i++) {
                const gx = ox + (w * i) / 6;
                cr.moveTo(gx, oy);
                cr.lineTo(gx, oy + h);
                cr.stroke();
            }
            for (let j = 1; j < 4; j++) {
                const gy = oy + (h * j) / 4;
                cr.moveTo(ox, gy);
                cr.lineTo(ox + w, gy);
                cr.stroke();
            }

            const { left, right, bottom, top } = this._edges;
            const topH = h * (top.size ?? 0.15);
            const divisions = Math.max(1, Math.min(5, Number(top.divisions ?? 3)));
            const slotW = w / divisions;
            for (let i = 0; i < divisions; i++) {
                const sx = ox + i * slotW;
                const slotCfg = top.slots?.[i];
                const isActiveSlot = this._finger?.active && this._finger.zone === 'top' && this._finger.slot === i;
                if (top.enabled && slotCfg?.enabled) {
                    cr.setSourceRGBA(0.62, 0.42, 0.95, isActiveSlot ? 0.58 : 0.30);
                } else {
                    cr.setSourceRGBA(0.45, 0.45, 0.50, 0.12);
                }
                cr.rectangle(sx + 1, oy, slotW - 2, topH);
                cr.fill();

                if (i > 0) {
                    cr.setSourceRGBA(1, 1, 1, 0.22);
                    cr.setLineWidth(1);
                    cr.moveTo(sx, oy);
                    cr.lineTo(sx, oy + topH);
                    cr.stroke();
                }

                cr.setSourceRGBA(1, 1, 1, top.enabled && slotCfg?.enabled ? 0.92 : 0.38);
                cr.selectFontFace('Sans', cairo.FontSlant.NORMAL, cairo.FontWeight.BOLD);
                cr.setFontSize(Math.min(11, Math.max(8.5, slotW * 0.13)));
                const text = (slotCfg?.label || `M${i + 1}`).slice(0, 12);
                const ext = cr.textExtents(text);
                cr.moveTo(sx + (slotW - ext.width) / 2, oy + topH / 2 + ext.height / 2 - 1);
                cr.showText(text);
            }

            const leftW = w * (left.size ?? 0.13);
            const leftActive = this._finger?.active && this._finger.zone === 'left';
            cr.setSourceRGBA(0.22, 0.62, 0.98, left.enabled ? (leftActive ? 0.58 : 0.28) : 0.08);
            cr.rectangle(ox, oy + topH, leftW, h - topH - h * (bottom.size ?? 0.15));
            cr.fill();
            this._drawVerticalLabel(cr, ox + leftW / 2, oy + h / 2, formatEdgeMapLabel(left, 'v'), left.enabled ? 0.9 : 0.32);

            const rightW = w * (right.size ?? 0.13);
            const rightActive = this._finger?.active && this._finger.zone === 'right';
            cr.setSourceRGBA(0.98, 0.68, 0.20, right.enabled ? (rightActive ? 0.58 : 0.28) : 0.08);
            cr.rectangle(ox + w - rightW, oy + topH, rightW, h - topH - h * (bottom.size ?? 0.15));
            cr.fill();
            this._drawVerticalLabel(cr, ox + w - rightW / 2, oy + h / 2, formatEdgeMapLabel(right, 'v'), right.enabled ? 0.9 : 0.32);

            const botH = h * (bottom.size ?? 0.15);
            const botActive = this._finger?.active && this._finger.zone === 'bottom';
            cr.setSourceRGBA(0.24, 0.80, 0.55, bottom.enabled ? (botActive ? 0.58 : 0.28) : 0.08);
            cr.rectangle(ox, oy + h - botH, w, botH);
            cr.fill();
            cr.setSourceRGBA(1, 1, 1, bottom.enabled ? 0.9 : 0.32);
            cr.selectFontFace('Sans', cairo.FontSlant.NORMAL, cairo.FontWeight.BOLD);
            cr.setFontSize(10.5);
            const bText = formatEdgeMapLabel(bottom, 'h').toUpperCase();
            const bExt = cr.textExtents(bText);
            cr.moveTo(ox + (w - bExt.width) / 2, oy + h - botH / 2 + bExt.height / 2 - 1);
            cr.showText(bText);

            cr.setSourceRGBA(1, 1, 1, 0.38);
            cr.selectFontFace('Sans', cairo.FontSlant.NORMAL, cairo.FontWeight.NORMAL);
            cr.setFontSize(12);
            const midText = this._finger?.modifier ? 'MODIFIER HELD — READY' : 'Single-Finger Gesture Area';
            const midExt = cr.textExtents(midText);
            cr.moveTo(ox + (w - midExt.width) / 2, oy + h / 2 + midExt.height / 2);
            cr.showText(midText);

            if (this._finger?.active) {
                const fx = ox + this._finger.x * w;
                const fy = oy + this._finger.y * h;
                cr.setSourceRGBA(1, 1, 1, 0.25);
                cr.arc(fx, fy, 13, 0, Math.PI * 2);
                cr.fill();
                cr.setSourceRGBA(
                    this._finger.modifier ? 0.35 : 1.0,
                    this._finger.modifier ? 0.95 : 1.0,
                    this._finger.modifier ? 0.65 : 1.0,
                    0.96
                );
                cr.arc(fx, fy, 6.5, 0, Math.PI * 2);
                cr.fill();
            }

            cr.restore();

            _roundedRect(cr, ox, oy, w, h, 14);
            cr.setSourceRGBA(
                this._finger?.modifier ? 0.35 : 1.0,
                this._finger?.modifier ? 0.90 : 1.0,
                this._finger?.modifier ? 0.60 : 1.0,
                this._finger?.modifier ? 0.85 : 0.24
            );
            cr.setLineWidth(this._finger?.modifier ? 2.5 : 1.5);
            cr.stroke();
        }

        _drawVerticalLabel(cr, cx, cy, text, alpha) {
            cr.save();
            cr.translate(cx, cy);
            cr.rotate(-Math.PI / 2);
            cr.setSourceRGBA(1, 1, 1, alpha);
            cr.selectFontFace('Sans', cairo.FontSlant.NORMAL, cairo.FontWeight.BOLD);
            cr.setFontSize(10.5);
            const ext = cr.textExtents(text);
            cr.moveTo(-ext.width / 2, ext.height / 2 - 1);
            cr.showText(text);
            cr.restore();
        }
    });
