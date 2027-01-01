/**
 * Files for the bulk import of Target Scheduler in N.I.N.A.
 * It reads the rotation as N.I.N.A. shows it, which is from north to east, and coordinates for J2000.
 */

const TargetScheduler = {
    // The name goes into the headers of the frames, so it is written like those of earlier frames
    name(target) {
        if (target.key) return target.key;
        if (target.name === 'Position') return `J${skyPosition(target.ra, target.dec).replace(/^(\d+)h (\d+)m \S+ ([+-]\d+)° (\d+)'.*/, '$1$2$3$4')}`;
        return target.name.replace(/^(M|NGC|IC|C|B) (?=\d)/, '$1').replace(/^Sh2-/, 'SH2-');
    },

    // One row for each target, or for each panel of a mosaic. The import can be limited to one type,
    // so that is the name of the target, which takes a single target or mosaic out of a list
    csv(wishes) {
        const quoted = (text) => /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        const rows = wishes.flatMap(w => mosaicPanels(w.ra, w.dec, [w.width, w.height], w.rotation, w.columns, w.rows, w.overlap).map((panel, _, { length }) => {
            const [, ra, dec] = /^(.*s) (.*)$/.exec(skyPosition(panel.ra, panel.dec));
            return [w.name, length > 1 ? `${w.name} ${panel.name}` : w.name, ra, dec, String(panel.rotation), '100'];
        }));
        return [['Type', 'Name', 'Ra', 'Dec', 'Rotation', 'ROI'], ...rows].map(row => row.map(quoted).join(',')).join('\r\n') + '\r\n';
    },

    // Without the mark at the start, Excel doesn't read the degree signs as UTF-8
    download(wishes, name) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob(['\ufeff', this.csv(wishes)], { type: 'text/csv' }));
        link.download = `${name.replace(/[^\w .+-]/g, '_')}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
};
