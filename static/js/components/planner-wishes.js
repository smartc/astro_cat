/**
 * The wish lists, with the framing of each target, in the Planner. With the Projects page, each list can belong to a profile of a computer.
 */

const PlannerWishes = {
    emits: ['open'],

    // Naming is 'new' or 'rename' while the name of a list is typed
    data: () => ({ computers: [], removing: null, naming: '', name: '', downloaded: [], error: '', note: '' }),

    watch: {
        'list.id'() { this.removing = null; this.naming = this.note = ''; },
        // They can have changed on the Configuration page
        wanted: { immediate: true, handler(wanted) { if (wanted) this.loadComputers(); } },
    },

    computed: {
        lists: () => WishLists.lists,
        list: () => WishLists.list,
        listed: () => WishLists.listed,
        projectsOn: () => ProjectsSwitch.on,
        wanted() { return this.projectsOn && this.$root.activeTab === 'planner'; },
        profiles() { return !this.projectsOn ? [] : this.computers.flatMap(c => c.profiles.map(p => ({ id: p.id, ...p.used, name: `${c.name} · ${p.name}` }))); },
        taken() { return this.listed.filter(w => this.downloaded.includes(w.id)); },
        last() { return this.lists.length === 1; },
        warning() { return this.listed.length ? `Delete it with ${this.listed.length} ${this.listed.length === 1 ? 'target' : 'targets'}?` : 'Delete it?'; },
    },

    methods: {
        async run(action) {
            this.error = this.note = '';
            try {
                await action();
            } catch (e) {
                this.error = e.response?.data?.detail?.toString() || e.message;
            }
        },
        openList(list) { WishLists.open(list); },
        async loadComputers() {
            try {
                this.computers = (await ApiService.projects.getComputers()).data.computers;
            } catch (e) {
                this.error = 'The profiles of N.I.N.A. could not be loaded.';
            }
        },
        // With the equipment of the profile, for the Planner
        setProfile(id) {
            const { telescope = null, camera = null } = this.profiles.find(p => p.id === id) || {};
            this.change({ profile: id || null, telescope, camera });
        },
        change(values) { this.run(() => WishLists.saveList({ name: this.list.name, ...values }, this.list)); },
        removeTaken() {
            this.run(async () => {
                for (const wish of this.taken) await WishLists.remove(wish);
            });
        },
        others() { return this.lists.filter(l => l.id !== this.list.id); },
        // What is chosen is "move" or "copy" with the other list. The framing stays as it is
        send(wish, event) {
            const [how, id] = event.target.value.split(' '), to = this.lists.find(l => l.id === Number(id)), { id: own, ...values } = wish;
            event.target.value = '';
            this.run(async () => {
                if (WishLists.wishes.some(w => w.list_id === to.id && w.name === wish.name)) throw new Error(`${to.name} already has ${wish.name}.`);
                await WishLists.save({ ...values, list_id: to.id }, how === 'move' ? wish : null);
                this.note = `${how === 'move' ? 'Moved' : 'Copied'} ${wish.name} to ${to.name}.`;
            });
        },
        about(wish) { return [wish.target.common, wish.target.kind].filter(Boolean).join(' · '); },
        panels: ({ columns, rows }) => columns * rows > 1 ? `${columns} × ${rows}` : '1',
        download() {
            const { name, kind } = this.list;
            TargetScheduler.download(this.listed, ['AstroCat', name, !name.toLowerCase().includes(kind?.toLowerCase()) && kind, new Date().toLocaleDateString('sv')].filter(Boolean).join(' '));
            this.downloaded = this.listed.map(w => w.id);
        },
        // A second click removes it
        remove(wish) {
            if (this.removing === wish.id) this.run(() => WishLists.remove(wish));
            this.removing = this.removing === wish.id ? null : wish.id;
        },
        removeList() {
            if (this.removing === 'list') this.run(() => WishLists.removeList(this.list));
            this.removing = this.removing === 'list' ? null : 'list';
        },
        startNaming(what) {
            this.naming = what;
            this.name = what === 'rename' ? this.list.name : '';
            this.$nextTick(() => this.$refs.name.select());
        },
        save() {
            const name = this.name.trim();
            const list = this.naming === 'rename' ? this.list : null;
            if (name && name !== list?.name) this.run(() => WishLists.saveList({ name }, list));
            this.naming = '';
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="Wish lists">
            <div class="flex flex-wrap items-center gap-3 mb-3">
                <h3 class="text-lg font-bold text-gray-800 mr-auto">Wish lists</h3>
                <button type="button" class="dash-button" :class="{ primary: projectsOn }" title="A CSV file for the bulk import of targets" :disabled="!listed.length" @click="download">Download for Target Scheduler</button>
            </div>
            <div class="flex flex-wrap items-center gap-3 mb-3 planner-lists">
                <div class="dash-switch" role="group" aria-label="Wish list">
                    <button v-for="each in lists" :key="each.id" type="button" :aria-pressed="each.id === list.id" @click="openList(each)">{{ each.name }}</button>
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
            <div class="planner-wish">
                <label v-if="profiles.length">Profile<select :value="list.profile || ''" @change="setProfile($event.target.value)">
                    <option value="">None</option>
                    <option v-if="list.profile && !profiles.some(p => p.id === list.profile)" :value="list.profile">One that isn't there any more</option>
                    <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select></label>
                <label>Targets for<select :value="list.kind || ''" @change="change({ kind: $event.target.value || null })"><option value="">Not set</option><option>Broadband</option><option>Narrowband</option><option>Combined</option></select></label>
                <label style="flex: 1 1 240px">Description<input :key="list.id" :value="list.description" type="text" maxlength="200" autocomplete="off" style="width: 100%" @change="change({ description: $event.target.value.trim() || null })"></label>
            </div>
            <p v-if="taken.length" role="status" class="mb-3 text-sm">Downloaded {{ taken.length === 1 ? taken[0].name : taken.length + ' targets' }}. Once {{ taken.length === 1 ? 'it is' : 'they are' }} in Target Scheduler, you can <button type="button" class="underline" @click="removeTaken">remove {{ taken.length === 1 ? 'it' : 'them' }} from this list</button> or <button type="button" class="underline" @click="downloaded = []">keep {{ taken.length === 1 ? 'it' : 'them' }}</button>.</p>
            <p v-if="note" role="status" class="mb-3 text-sm text-gray-700">{{ note }}</p>
            <p v-if="error" role="alert" class="mb-3 text-sm text-red-700">{{ error }}</p>
            <p v-if="!listed.length" class="text-sm text-gray-600">No targets on this list yet. Add them from the suggestions below, or when you frame a target.</p>
            <div v-else class="frame-table-box"><table class="frame-table planner-list">
                <thead><tr><th scope="col" class="total">Target</th><th scope="col">Telescope and camera</th><th scope="col">Panels</th><th scope="col">Rotation</th><th v-if="!last"></th><th></th></tr></thead>
                <tbody><tr v-for="wish in listed" :key="wish.id">
                    <th scope="row" class="total"><button type="button" @click="$emit('open', wish)">{{ wish.name }}</button> <small>{{ about(wish) }}</small></th>
                    <td>{{ wish.telescope }} · {{ wish.camera }}</td><td>{{ panels(wish) }}</td><td>{{ wish.rotation }}°</td>
                    <td v-if="!last"><select class="dash-button small" :aria-label="'Move or copy ' + wish.name" @change="send(wish, $event)"><option value="">Move or copy</option>
                        <optgroup label="Move to"><option v-for="l in others()" :key="l.id" :value="'move ' + l.id">{{ l.name }}</option></optgroup>
                        <optgroup label="Copy to"><option v-for="l in others()" :key="l.id" :value="'copy ' + l.id">{{ l.name }}</option></optgroup></select></td>
                    <td><button type="button" class="dash-button small" @click="remove(wish)" @blur="removing = null">{{ removing === wish.id ? 'Remove it?' : 'Remove' }}</button></td>
                </tr></tbody>
            </table></div>
        </section>
    `,
};
