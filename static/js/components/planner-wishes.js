/**
 * The planner's wish lists, with the framing of each target.
 */

const PlannerWishes = {
    props: { wishes: Array, lists: Array, list: Object },
    emits: ['open', 'remove', 'open-list', 'save-list', 'remove-list'],

    // Naming is 'new' or 'rename' while the name of a list is typed
    data: () => ({ removing: null, naming: '', name: '' }),

    watch: { list() { this.removing = null; this.naming = ''; } },

    computed: {
        listed() { return this.on(this.list); },
        last() { return this.lists.length === 1; },
        warning() { return this.listed.length ? `Delete it with ${this.listed.length} ${this.listed.length === 1 ? 'target' : 'targets'}?` : 'Delete it?'; },
    },

    methods: {
        on(list) { return this.wishes.filter(w => w.list_id === list.id); },
        about(wish) { return [wish.target.common, wish.target.kind].filter(Boolean).join(' · '); },
        panels: ({ columns, rows }) => columns * rows > 1 ? `${columns} × ${rows}` : '1',
        download() { TargetScheduler.download(this.listed, `AstroCat ${this.list.name} ${new Date().toLocaleDateString('sv')}`); },
        // A second click removes it
        remove(wish) {
            if (this.removing === wish.id) this.$emit('remove', wish);
            this.removing = this.removing === wish.id ? null : wish.id;
        },
        removeList() {
            if (this.removing === 'list') this.$emit('remove-list', this.list);
            this.removing = this.removing === 'list' ? null : 'list';
        },
        startNaming(what) {
            this.naming = what;
            this.name = what === 'rename' ? this.list.name : '';
            this.$nextTick(() => this.$refs.name.select());
        },
        save() {
            const name = this.name.trim();
            if (name && !(this.naming === 'rename' && name === this.list.name)) this.$emit('save-list', name, this.naming === 'rename' ? this.list : null);
            this.naming = '';
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="Wish lists">
            <div class="flex flex-wrap items-center gap-3 mb-3">
                <h3 class="text-lg font-bold text-gray-800 mr-auto">Wish lists</h3>
                <button type="button" class="dash-button" title="A CSV file for the bulk import of targets" :disabled="!listed.length" @click="download">Export for Target Scheduler</button>
            </div>
            <div class="flex flex-wrap items-center gap-3 mb-3 planner-lists">
                <div class="dash-switch" role="group" aria-label="Wish list">
                    <button v-for="each in lists" :key="each.id" type="button" :aria-pressed="each.id === list.id" @click="$emit('open-list', each)">{{ each.name }} ({{ on(each).length }})</button>
                </div>
                <form v-if="naming" class="flex flex-wrap items-center gap-2" @submit.prevent="save" @keydown.esc="naming = ''">
                    <input ref="name" v-model="name" type="text" maxlength="50" required autocomplete="off" :aria-label="naming === 'new' ? 'Name of the new list' : 'New name of the list'" placeholder="Name, such as a rig">
                    <button type="submit" class="dash-button small">Save</button>
                    <button type="button" class="dash-button small" @click="naming = ''">Cancel</button>
                </form>
                <template v-else>
                    <button type="button" class="dash-button small" @click="startNaming('new')">New list</button>
                    <button type="button" class="dash-button small" @click="startNaming('rename')">Rename</button>
                    <button v-if="!last" type="button" class="dash-button small" @click="removeList" @blur="removing = null">{{ removing === 'list' ? warning : 'Delete' }}</button>
                </template>
            </div>
            <p v-if="!listed.length" class="text-sm text-gray-600">No targets on this list yet. Add them from the suggestions below, or when you frame a target.</p>
            <div v-else class="frame-table-box"><table class="frame-table planner-list">
                <thead><tr><th scope="col" class="total">Target</th><th scope="col">Telescope and camera</th><th scope="col">Panels</th><th scope="col">Rotation</th><th></th></tr></thead>
                <tbody><tr v-for="wish in listed" :key="wish.id">
                    <th scope="row" class="total"><button type="button" @click="$emit('open', wish)">{{ wish.name }}</button> <small>{{ about(wish) }}</small></th>
                    <td>{{ wish.telescope }} · {{ wish.camera }}</td><td>{{ panels(wish) }}</td><td>{{ wish.rotation }}°</td>
                    <td><button type="button" class="dash-button small" @click="remove(wish)" @blur="removing = null">{{ removing === wish.id ? 'Remove it?' : 'Remove' }}</button></td>
                </tr></tbody>
            </table></div>
        </section>
    `,
};
