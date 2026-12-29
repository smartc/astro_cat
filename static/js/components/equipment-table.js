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
                    <td v-for="c in columns" :key="c.key" :class="{ number: c.number }" :data-label="c.label">{{ shown(r[c.key]) }}</td>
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
                if (empty(x) || empty(y)) return empty(x) - empty(y);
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
                <p v-if="saved && files" class="text-gray-600" style="flex: 1 1 180px;">Can't be deleted: {{ files.toLocaleString() }} {{ files === 1 ? 'file was' : 'files were' }} taken with it.</p>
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
