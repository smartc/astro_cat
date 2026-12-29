/**
 * Equipment Tab Component
 * Manage cameras, telescopes, and filters
 */

const EquipmentTab = {
    components: { AstrobinLink, EquipmentFormButtons, EquipmentStats, EquipmentTable, FiltersPanel },

    data() {
        return {
            cameras: [],
            telescopes: [],
            showEditModal: false,
            editingItem: null,
            editType: '',
            newItem: {},
            saving: false,
            formError: '',
            activeEquipmentType: 'cameras',
        };
    },

    template: `
        <div class="space-y-6">
            <!-- Equipment Type Selector -->
            <div class="bg-white rounded-lg shadow p-4">
                <div class="flex flex-wrap gap-2">
                    <button 
                        @click="activeEquipmentType = 'cameras'" 
                        :class="{ primary: activeEquipmentType === 'cameras' }" :aria-pressed="activeEquipmentType === 'cameras'"
                        class="dash-button">
                        📷 Cameras
                    </button>
                    <button 
                        @click="activeEquipmentType = 'telescopes'" 
                        :class="{ primary: activeEquipmentType === 'telescopes' }" :aria-pressed="activeEquipmentType === 'telescopes'"
                        class="dash-button">
                        🔭 Telescopes
                    </button>
                    <button 
                        @click="activeEquipmentType = 'filters'" 
                        :class="{ primary: activeEquipmentType === 'filters' }" :aria-pressed="activeEquipmentType === 'filters'"
                        class="dash-button">
                        🎨 Filters
                    </button>
                </div>
            </div>

            <!-- Cameras Section -->
            <div v-if="activeEquipmentType === 'cameras'" class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold">Cameras</h2>
                        <button @click="addNewCamera" class="dash-button primary">Add a camera</button>
                    </div>
                    
                    <equipment-table kind="camera" title="Camera" :rows="cameraRows" :columns="cameraColumns" @edit="edit"></equipment-table>
                </div>
            </div>

            <!-- Telescopes Section -->
            <div v-if="activeEquipmentType === 'telescopes'" class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold">Telescopes</h2>
                        <button @click="addNewTelescope" class="dash-button primary">Add a telescope</button>
                    </div>
                    
                    <equipment-table kind="telescope" title="Telescope" :rows="telescopeRows" :columns="telescopeColumns" @edit="edit"></equipment-table>
                </div>
            </div>

            <filters-panel v-if="activeEquipmentType === 'filters'"></filters-panel>

            <!-- Edit form -->
            <div v-if="showEditModal" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
                <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="equipment-title" @submit.prevent="saveItem">
                    <h3 id="equipment-title" class="text-lg font-bold px-5 py-4 border-b">{{ editingItem ? 'Edit ' + (editingItem.camera || editingItem.scope) : 'Add a ' + kind }}</h3>
                    <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                        <equipment-stats v-if="editingItem?.stats" :stats="editingItem.stats"></equipment-stats>
                        <template v-if="kind === 'camera'">
                            <label class="block font-medium">Name
                                    <input v-model="newItem.camera" type="text" required maxlength="50" :readonly="!!editingItem" :class="{ 'bg-gray-50': editingItem }" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                            <div class="grid grid-cols-2 gap-4">
                                <label class="block font-medium">Manufacturer
                                    <input v-model="newItem.brand" type="text" maxlength="50" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Type
                                    <select v-model="newItem.type" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"><option>CMOS</option><option>CCD</option><option>DSLR</option></select>
                                </label>
                                <label class="block font-medium">Width, pixels
                                    <input v-model.number="newItem.x" type="number" min="0" step="1" required class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Height, pixels
                                    <input v-model.number="newItem.y" type="number" min="0" step="1" required class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Pixel size, µm
                                    <input v-model.number="newItem.pixel" type="number" min="0" step="any" required class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Sensor
                                    <select v-model="newItem.rgb" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"><option :value="false">Mono</option><option :value="true">Color</option></select>
                                </label>
                            </div>
                            <label class="block font-medium">Names in the INSTRUME header, one on each line
                                <textarea v-model="newItem.instrument_match" rows="2" maxlength="1000" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"></textarea>
                                <span class="block mt-1 font-normal text-gray-600">Part of the name is enough. This tells the camera from others with the same number of pixels.</span>
                            </label>
                        </template>
                        <template v-else>
                            <label class="block font-medium">Name
                                    <input v-model="newItem.scope" type="text" required maxlength="50" :readonly="!!editingItem" :class="{ 'bg-gray-50': editingItem }" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                            <div class="grid grid-cols-2 gap-4">
                                <label class="block font-medium">Manufacturer
                                    <input v-model="newItem.make" type="text" maxlength="50" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Type
                                    <input v-model="newItem.type" type="text" maxlength="20" placeholder="Refractor, Reflector or Lens" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Focal length, mm
                                    <input v-model.number="newItem.focal" type="number" min="0" step="any" required class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                                <label class="block font-medium">Aperture, mm
                                    <input v-model.number="newItem.aperture" type="number" min="0" step="any" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                            </div>
                            <label class="block font-medium">Design
                                    <input v-model="newItem.subtype" type="text" maxlength="50" placeholder="Triplet APO" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                        </template>
                        <label class="block font-medium">Details
                            <textarea v-model="newItem.comments" rows="3" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"></textarea>
                        </label>
                        <div>
                            <div class="flex items-center gap-2"><label for="equipment-astrobin" class="font-medium">AstroBin ID</label><astrobin-link v-if="typedId" :kind="kind" :id="typedId"></astrobin-link></div>
                            <input id="equipment-astrobin" v-model="newItem.astrobin" type="text" maxlength="300" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal" aria-describedby="equipment-astrobin-hint">
                            <span id="equipment-astrobin-hint" class="block mt-1 text-gray-600">The number, or the address of the page on AstroBin.</span>
                        </div>
                        <p v-if="formError" role="alert" class="text-red-800">{{ formError }}</p>
                    </div>
                    <equipment-form-buttons :name="editingItem?.camera || editingItem?.scope" :saved="!!editingItem" :files="editingItem?.stats?.files" :saving="saving" @cancel="closeEditModal" @remove="removeItem"></equipment-form-buttons>
                </form>
            </div>
        </div>
    `,
    
    methods: {
        async loadEquipment() {
            try {
                this.loading = true;
                const response = await axios.get('/api/equipment/all');
                this.cameras = response.data.cameras || [];
                this.telescopes = response.data.telescopes || [];
            } catch (error) {
                console.error('Error loading equipment:', error);
                this.$root.errorMessage = 'Failed to load equipment data';
            } finally {
                this.loading = false;
            }
        },
        
        addNewCamera() {
            this.newItem = { camera: '', brand: '', type: 'CMOS', x: '', y: '', pixel: '', bin: 1, rgb: false, comments: '', instrument_match: '', astrobin: '' };
            this.editingItem = null;
            this.formError = '';
            this.showEditModal = true;
        },
        
        addNewTelescope() {
            this.newItem = { scope: '', make: '', type: '', focal: '', aperture: '', subtype: '', comments: '', astrobin: '' };
            this.editingItem = null;
            this.formError = '';
            this.showEditModal = true;
        },
        
        edit(item) {
            this.newItem = { ...item, astrobin: String(item.astrobin_id || '') };
            this.editingItem = item;
            this.formError = '';
            this.showEditModal = true;
        },
        
        async saveItem() {
            this.saving = true;
            this.formError = '';
            try {
                const endpoint = `/api/equipment/${this.activeEquipmentType}`;
                for (const key of ['pixel', 'aperture']) if (this.newItem[key] === '') this.newItem[key] = null;
                if (this.editingItem) {
                    await axios.put(endpoint, this.newItem);
                } else {
                    await axios.post(endpoint, this.newItem);
                }
                await this.loadEquipment();
                this.closeEditModal();
            } catch (error) {
                console.error('Error saving item:', error);
                const detail = error.response?.data?.detail;
                this.formError = typeof detail === 'string' ? detail : 'The change could not be saved.';
            } finally {
                this.saving = false;
            }
        },
        
        async removeItem() {
            this.saving = true;
            this.formError = '';
            try {
                const name = this.editingItem.camera || this.editingItem.scope;
                await axios.delete(`/api/equipment/${this.activeEquipmentType}/${encodeURIComponent(name)}`);
                await this.loadEquipment();
                this.closeEditModal();
            } catch (error) {
                console.error('Error deleting item:', error);
                const detail = error.response?.data?.detail;
                this.formError = typeof detail === 'string' ? detail : `The ${this.kind} could not be deleted.`;
            } finally {
                this.saving = false;
            }
        },
        
        closeEditModal() {
            this.showEditModal = false;
            this.editingItem = null;
            this.newItem = {};
        },
    },

    computed: {
        kind() { return this.activeEquipmentType.slice(0, -1); },
        typedId() { return AstroBin.number(this.kind, this.newItem.astrobin); },

        cameraColumns: () => [
            { key: 'maker', label: 'Manufacturer' },
            { key: 'sensor', label: 'Sensor' },
            { key: 'size', label: 'Pixels', number: true },
            { key: 'pixel', label: 'Pixel size, µm', number: true },
            ...EQUIPMENT_USE.columns,
        ],
        telescopeColumns: () => [
            { key: 'maker', label: 'Manufacturer' },
            { key: 'focal', label: 'Focal length, mm', number: true },
            { key: 'aperture', label: 'Aperture, mm', number: true },
            ...EQUIPMENT_USE.columns,
        ],
        cameraRows() {
            return this.cameras.map(c => ({ ...c, ...EQUIPMENT_USE.row(c), key: c.camera, name: c.camera, size: `${c.x} × ${c.y}`, sensor: `${c.type} ${c.rgb ? 'color' : 'mono'}`.trim(), maker: c.brand, about: [c.comments].filter(Boolean), item: c }));
        },
        telescopeRows() {
            return this.telescopes.map(t => ({ ...t, ...EQUIPMENT_USE.row(t), key: t.scope, name: t.scope, maker: t.make, about: [t.subtype || t.type, t.comments].filter(Boolean), item: t }));
        },
    },
    
    mounted() {
        this.loadEquipment();
    }
};

window.EquipmentTab = EquipmentTab;