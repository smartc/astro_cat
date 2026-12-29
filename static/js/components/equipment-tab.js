/**
 * Equipment Tab Component
 * Manage cameras, telescopes, and filters
 */

const EquipmentTab = {
    components: { FiltersPanel },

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
            activeEquipmentType: 'cameras',  // ADD THIS LINE
            cameraSortBy: 'camera',
            cameraSortOrder: 'asc',
            telescopeSortBy: 'scope',
            telescopeSortOrder: 'asc'
        };
    },

    template: `
        <div class="space-y-6">
            <!-- Equipment Type Selector -->
            <div class="bg-white rounded-lg shadow p-4">
                <div class="flex space-x-4">
                    <button 
                        @click="activeEquipmentType = 'cameras'" 
                        :class="activeEquipmentType === 'cameras' ? 'btn-blue' : 'btn-gray'"
                        class="btn">
                        📷 Cameras
                    </button>
                    <button 
                        @click="activeEquipmentType = 'telescopes'" 
                        :class="activeEquipmentType === 'telescopes' ? 'btn-blue' : 'btn-gray'"
                        class="btn">
                        🔭 Telescopes
                    </button>
                    <button 
                        @click="activeEquipmentType = 'filters'" 
                        :class="activeEquipmentType === 'filters' ? 'btn-blue' : 'btn-gray'"
                        class="btn">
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
                    
                    <div class="table-container">
                        <table class="w-full">
                             <thead>
                                <tr class="bg-gray-50">
                                    <th @click="sortCameras('camera')" class="px-4 py-2 text-left text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Camera {{ getSortIcon('camera', 'camera') }}
                                    </th>
                                    <th @click="sortCameras('type')" class="px-4 py-2 text-left text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Type {{ getSortIcon('camera', 'type') }}
                                    </th>
                                    <th @click="sortCameras('x')" class="px-4 py-2 text-right text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        X Pixels {{ getSortIcon('camera', 'x') }}
                                    </th>
                                    <th @click="sortCameras('y')" class="px-4 py-2 text-right text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Y Pixels {{ getSortIcon('camera', 'y') }}
                                    </th>
                                    <th @click="sortCameras('pixel')" class="px-4 py-2 text-right text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Pixel (µm) {{ getSortIcon('camera', 'pixel') }}
                                    </th>
                                    <th class="px-4 py-2 text-left text-sm font-semibold text-gray-700">AstroBin</th>
                                    <th class="px-4 py-2 text-center text-sm font-semibold text-gray-700">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="camera in sortedCameras" :key="camera.camera" class="border-t hover:bg-gray-50">
                                    <td class="px-4 py-2 text-left" style="min-width: 220px; max-width: min(600px, 65vw);"><span class="font-medium">{{ camera.camera }}</span><span class="block text-sm text-gray-600">{{ camera.brand }}<template v-if="camera.brand && camera.comments">. </template>{{ camera.comments }}</span></td>
                                    <td class="px-4 py-2 text-left">{{ camera.type }}</td>
                                    <td class="px-4 py-2 text-right">{{ camera.x }}</td>
                                    <td class="px-4 py-2 text-right">{{ camera.y }}</td>
                                    <td class="px-4 py-2 text-right">{{ camera.pixel }}</td>
                                    <td class="px-4 py-2 text-left"><a v-if="camera.astrobin_id" :href="astrobinPage(camera.astrobin_id)" target="_blank" rel="noopener" class="text-blue-600 hover:underline" :aria-label="camera.camera + ' on AstroBin, opens a new tab'">{{ camera.astrobin_id }}</a></td>
                                    <td class="px-4 py-2 text-center">
                                        <button @click="editCamera(camera)" class="text-blue-600 hover:text-blue-800 mr-2">Edit</button>
                                        <button @click="deleteCamera(camera)" class="text-red-600 hover:text-red-800">Delete</button>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <!-- Telescopes Section -->
            <div v-if="activeEquipmentType === 'telescopes'" class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold">Telescopes</h2>
                        <button @click="addNewTelescope" class="dash-button primary">Add a telescope</button>
                    </div>
                    
                    <div class="table-container">
                        <table class="w-full">
                            <thead>
                                <tr class="bg-gray-50">
                                    <th @click="sortTelescopes('scope')" class="px-4 py-2 text-left text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Telescope {{ getSortIcon('telescope', 'scope') }}
                                    </th>
                                    <th @click="sortTelescopes('focal')" class="px-4 py-2 text-right text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Focal (mm) {{ getSortIcon('telescope', 'focal') }}
                                    </th>
                                    <th @click="sortTelescopes('aperture')" class="px-4 py-2 text-right text-sm font-semibold text-gray-700 cursor-pointer hover:bg-gray-100">
                                        Aperture (mm) {{ getSortIcon('telescope', 'aperture') }}
                                    </th>
                                    <th class="px-4 py-2 text-left text-sm font-semibold text-gray-700">AstroBin</th>
                                    <th class="px-4 py-2 text-center text-sm font-semibold text-gray-700">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="telescope in sortedTelescopes" :key="telescope.scope" class="border-t hover:bg-gray-50">
                                    <td class="px-4 py-2 text-left" style="min-width: 220px; max-width: min(600px, 65vw);"><span class="font-medium">{{ telescope.scope }}</span><span class="block text-sm text-gray-600">{{ [[telescope.make, telescope.subtype || telescope.type].filter(Boolean).join(', '), telescope.comments].filter(Boolean).join('. ') }}</span></td>
                                    <td class="px-4 py-2 text-right">{{ telescope.focal }}</td>
                                    <td class="px-4 py-2 text-right">{{ telescope.aperture }}</td>
                                    <td class="px-4 py-2 text-left"><a v-if="telescope.astrobin_id" :href="astrobinPage(telescope.astrobin_id)" target="_blank" rel="noopener" class="text-blue-600 hover:underline" :aria-label="telescope.scope + ' on AstroBin, opens a new tab'">{{ telescope.astrobin_id }}</a></td>
                                    <td class="px-4 py-2 text-center">
                                        <button @click="editTelescope(telescope)" class="text-blue-600 hover:text-blue-800 mr-2">Edit</button>
                                        <button @click="deleteTelescope(telescope)" class="text-red-600 hover:text-red-800">Delete</button>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <filters-panel v-if="activeEquipmentType === 'filters'"></filters-panel>

            <!-- Edit form -->
            <div v-if="showEditModal" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
                <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="equipment-title" @submit.prevent="saveItem">
                    <h3 id="equipment-title" class="text-lg font-bold px-5 py-4 border-b">{{ editingItem ? 'Edit ' + (editingItem.camera || editingItem.scope) : 'Add a ' + kind }}</h3>
                    <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                        <template v-if="kind === 'camera'">
                            <label class="block font-medium">Name
                                    <input v-model="newItem.camera" type="text" required maxlength="50" :readonly="!!editingItem" :class="{ 'bg-gray-50': editingItem }" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                                </label>
                            <div class="grid grid-cols-2 gap-4">
                                <label class="block font-medium">Brand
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
                                <label class="block font-medium">Brand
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
                        <label class="block font-medium">AstroBin ID
                            <input id="equipment-astrobin" v-model="newItem.astrobin" type="text" maxlength="300" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                            <span class="block mt-1 font-normal text-gray-600">The number, or the address of the page on AstroBin.</span>
                        </label>
                        <p v-if="typedId" style="margin-top: 4px;"><a :href="astrobinPage(typedId)" target="_blank" rel="noopener" class="text-blue-600 hover:underline">Open {{ typedId }} on AstroBin</a></p>
                        <p v-if="formError" role="alert" class="text-red-800">{{ formError }}</p>
                    </div>
                    <div class="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                        <button type="button" data-dialog-close class="dash-button" :disabled="saving" @click="closeEditModal">Cancel</button>
                        <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save' }}</button>
                    </div>
                </form>
            </div>
        </div>
    `,
    
    methods: {
        astrobinPage(id) { return AstroBin.page(this.kind, id); },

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
        
        editCamera(camera) {
            this.newItem = { ...camera, astrobin: String(camera.astrobin_id || '') };
            this.editingItem = camera;
            this.formError = '';
            this.showEditModal = true;
        },
        
        editTelescope(telescope) {
            this.newItem = { ...telescope, astrobin: String(telescope.astrobin_id || '') };
            this.editingItem = telescope;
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
        
        async deleteCamera(camera) {
            if (!confirm(`Delete camera ${camera.camera}?`)) return;
            try {
                await axios.delete(`/api/equipment/cameras/${encodeURIComponent(camera.camera)}`);
                await this.loadEquipment();
            } catch (error) {
                console.error('Error deleting camera:', error);
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to delete camera';
            }
        },
        
        async deleteTelescope(telescope) {
            if (!confirm(`Delete telescope ${telescope.scope}?`)) return;
            try {
                await axios.delete(`/api/equipment/telescopes/${encodeURIComponent(telescope.scope)}`);
                await this.loadEquipment();
            } catch (error) {
                console.error('Error deleting telescope:', error);
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to delete telescope';
            }
        },
        
        closeEditModal() {
            this.showEditModal = false;
            this.editingItem = null;
            this.newItem = {};
        },

        sortCameras(column) {
            if (this.cameraSortBy === column) {
                this.cameraSortOrder = this.cameraSortOrder === 'asc' ? 'desc' : 'asc';
            } else {
                this.cameraSortBy = column;
                this.cameraSortOrder = 'asc';
            }
        },
        
        sortTelescopes(column) {
            if (this.telescopeSortBy === column) {
                this.telescopeSortOrder = this.telescopeSortOrder === 'asc' ? 'desc' : 'asc';
            } else {
                this.telescopeSortBy = column;
                this.telescopeSortOrder = 'asc';
            }
        },
        
        getSortIcon(type, column) {
            let sortBy, sortOrder;
            if (type === 'camera') {
                sortBy = this.cameraSortBy;
                sortOrder = this.cameraSortOrder;
            } else {
                sortBy = this.telescopeSortBy;
                sortOrder = this.telescopeSortOrder;
            }
            
            if (sortBy !== column) return '↕';
            return sortOrder === 'asc' ? '↑' : '↓';
        },
    },

    computed: {
        kind() { return this.activeEquipmentType.slice(0, -1); },
        typedId() { return AstroBin.number(this.kind, this.newItem.astrobin); },

        sortedCameras() {
            return [...this.cameras].sort((a, b) => {
                let aVal = a[this.cameraSortBy];
                let bVal = b[this.cameraSortBy];
                
                // Handle numeric fields
                if (['x', 'y', 'pixel'].includes(this.cameraSortBy)) {
                    aVal = Number(aVal) || 0;
                    bVal = Number(bVal) || 0;
                }
                
                if (aVal < bVal) return this.cameraSortOrder === 'asc' ? -1 : 1;
                if (aVal > bVal) return this.cameraSortOrder === 'asc' ? 1 : -1;
                return 0;
            });
        },
        sortedTelescopes() {
            return [...this.telescopes].sort((a, b) => {
                let aVal = a[this.telescopeSortBy];
                let bVal = b[this.telescopeSortBy];
                
                // Handle numeric fields
                if (['focal', 'aperture'].includes(this.telescopeSortBy)) {
                    aVal = Number(aVal) || 0;
                    bVal = Number(bVal) || 0;
                }
                
                if (aVal < bVal) return this.telescopeSortOrder === 'asc' ? -1 : 1;
                if (aVal > bVal) return this.telescopeSortOrder === 'asc' ? 1 : -1;
                return 0;
            });
        },
    },
    
    mounted() {
        this.loadEquipment();
    }
};

window.EquipmentTab = EquipmentTab;