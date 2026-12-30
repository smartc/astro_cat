/**
 * What the pages for cameras, telescopes and filters share: the table, the link to AstroBin and the buttons of the form.
 */

const AstrobinLink = {
    props: { kind: String, id: [Number, String], name: String },
    template: `
        <a :href="page" target="_blank" rel="noopener" class="astrobin-link" title="Open on AstroBin" :aria-label="(name || 'Number ' + id) + ' on AstroBin, opens a new tab'">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>
        </a>
    `,
    computed: { page() { return AstroBin.page(this.kind, this.id); } },
};

/**
 * The first column opens the form, and the last is the AstroBin ID.
 * rows: { key, name, about: [lines], astrobin_id, item, and a value for each column }
 * columns: { key, label, number }
 */
const EquipmentTable = {
    components: { AstrobinLink },
    props: { kind: String, title: String, rows: Array, columns: Array },
    emits: ['edit'],
    data: () => ({ by: '', down: false }),
    template: `
        <table class="equipment-table">
            <thead>
                <tr>
                    <th v-for="c in all" :key="c.key" scope="col" :class="{ number: c.number }" :aria-sort="by === c.key ? (down ? 'descending' : 'ascending') : 'none'">
                        <button type="button" @click="sort(c.key)">{{ c.label }} <span aria-hidden="true">{{ by !== c.key ? '↕' : down ? '↓' : '↑' }}</span></button>
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="r in sorted" :key="r.key">
                    <td class="equipment-name">
                        <button type="button" :aria-label="'Edit ' + r.name + (r.about[0] ? ', ' + r.about[0] : '')" @click="$emit('edit', r.item)">
                            <strong>{{ r.name }}</strong>
                            <span v-for="line in r.about" :key="line">{{ line }}</span>
                        </button>
                    </td>
                    <td v-for="c in columns" :key="c.key" :class="{ number: c.number, 'whitespace-nowrap': c.key === 'size' }" :data-label="c.label">{{ shown(r[c.key]) }}</td>
                    <td data-label="AstroBin ID"><span v-if="r.astrobin_id" class="astrobin-id">{{ r.astrobin_id }}<astrobin-link :kind="kind" :id="r.astrobin_id" :name="r.name"></astrobin-link></span><template v-else>–</template></td>
                </tr>
            </tbody>
        </table>
    `,
    computed: {
        all() { return [{ key: 'name', label: this.title }, ...this.columns, { key: 'astrobin_id', label: 'AstroBin ID' }]; },
        sorted() {
            if (!this.by) return this.rows;
            const empty = v => v === null || v === undefined || v === '';
            return [...this.rows].sort((a, b) => {
                const [x, y] = [a[this.by], b[this.by]];
                if (empty(x) !== empty(y)) return empty(x) - empty(y);
                if (x === y) return a.name.localeCompare(b.name, undefined, { numeric: true });
                const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
                return this.down ? -order : order;
            });
        },
    },
    methods: {
        shown(v) { return v === null || v === undefined || v === '' ? '–' : v.toLocaleString(); },
        sort(key) {
            this.down = this.by === key && !this.down;
            this.by = key;
        },
    },
};

/** The columns for what an item was used for, which are the same for all kinds */
const EQUIPMENT_USE = {
    columns: [
        { key: 'lights', label: 'Light frames', number: true },
        { key: 'hours', label: 'Hours', number: true },
    ],
    row: item => ({ lights: item.stats?.lights ?? 0, hours: item.stats?.hours ?? 0 }),
};

/** What an item was used for, in the form */
const EquipmentStats = {
    props: { stats: Object },
    template: `
        <section class="equipment-stats" aria-label="Use">
            <dl v-if="stats.files">
                <div v-for="[label, value] in figures" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
            </dl>
            <p v-if="stats.top.length"><span class="text-gray-600">Most hours on: </span>{{ stats.top.map(t => t.name + ' (' + t.hours.toLocaleString() + ' h)').join(', ') }}</p>
            <p v-if="calibration"><span class="text-gray-600">Calibration: </span>{{ calibration }}</p>
            <p v-if="!stats.files" class="text-gray-600">No files in the catalog were taken with it.</p>
        </section>
    `,
    computed: {
        figures() {
            const s = this.stats;
            const figures = [['Light frames', s.lights.toLocaleString()]];
            if (s.lights) figures.push(['Integration', s.hours.toLocaleString() + ' h'], ['Imaging sessions', s.sessions.toLocaleString()],
                ['Targets', s.targets.toLocaleString()], ['First light frame', s.first || '–'], ['Last light frame', s.last || '–']);
            return figures;
        },
        calibration() {
            const s = this.stats;
            return [[s.flat, s.flat === 1 ? 'flat' : 'flats'], [s.dark, s.dark === 1 ? 'dark' : 'darks'], [s.bias, 'bias']]
                .filter(([count]) => count).map(([count, name]) => count.toLocaleString() + ' ' + name).join(', ');
        },
    },
};

/** Cancel and Save, and Delete, which asks again. It isn't offered while files use the item, which the server also checks. */
const EquipmentFormButtons = {
    props: { name: String, saved: Boolean, files: Number, saving: Boolean },
    emits: ['cancel', 'remove'],
    data: () => ({ asking: false }),
    template: `
        <div class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
            <template v-if="asking">
                <p role="alert" class="font-medium" style="margin-right: auto;">Delete {{ name }}?</p>
                <button ref="keep" type="button" data-dialog-close class="dash-button" :disabled="saving" @click="asking = false">Keep</button>
                <button type="button" class="dash-button danger" :disabled="saving" @click="$emit('remove')">{{ saving ? 'Deleting…' : 'Delete' }}</button>
            </template>
            <template v-else>
                <p v-if="saved && files" class="text-gray-600" style="flex: 1 1 140px;">Can't be deleted: {{ files.toLocaleString() }} {{ files === 1 ? 'file was' : 'files were' }} taken with it.</p>
                <button v-else-if="saved" type="button" class="dash-button danger" style="margin-right: auto;" :disabled="saving" @click="ask">Delete…</button>
                <button type="button" data-dialog-close class="dash-button" :disabled="saving" @click="$emit('cancel')">Cancel</button>
                <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save' }}</button>
            </template>
        </div>
    `,
    methods: {
        async ask() {
            this.asking = true;
            await this.$nextTick();
            this.$refs.keep.focus();
        },
    },
};
