import { db, firestore, auth } from './firebase-init.js';

let quill;
let wikiDataCache = []; // 取得したWikiデータを保持しておく配列
// 保存済みの値(★や💀)は変えず、表示だけ文字にする
const DIFFICULTY_LABELS = { '★☆☆': '易しい', '★★☆': '普通', '★★★': '難しい', '💀💀💀': '要注意' };
const getDifficultyLabel = value => DIFFICULTY_LABELS[value] || value || '難易度不明';
// Quill本体は、エディタを初めて開くときに読み込む
async function initQuill() {
    if (quill) return;
    if (!window.Quill) {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.quilljs.com/1.3.6/quill.min.js';
            script.onload = resolve;
            script.onerror = () => reject(new Error('エディタの読み込みに失敗しました'));
            document.head.appendChild(script);
        });
    }
    quill = new Quill('#wiki-editor', {
        theme: 'snow',
        modules: {
            toolbar: [
                [{ 'header': [2, 3, false] }],
                ['bold', 'color'],
                [{ 'list': 'bullet' }, { 'list': 'ordered' }]
            ]
        },
    });
}
export function setupInfoHandlers(DOMElements) {
    DOMElements.showAddWikiButton.addEventListener('click', async () => {
        await initQuill();
        DOMElements.wikiForm.reset();
        DOMElements.wikiForm.querySelector('#wiki-id').value = '';
        loadVehicleOptions();
        quill.root.innerHTML = '';
        DOMElements.wikiModal.querySelector('h3').textContent = 'Wikiを新規作成';
        DOMElements.wikiModal.classList.remove('hidden');
    });

    const btnUploadImage = DOMElements.wikiForm.querySelector('#btn-upload-wiki-image');
    const imageInput = DOMElements.wikiForm.querySelector('#wiki-image-file');
    const statusSpan = DOMElements.wikiForm.querySelector('#wiki-upload-status');

    btnUploadImage.addEventListener('click', () => {
        imageInput.click();
    });

    imageInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        statusSpan.textContent = 'アップロード中...';
        try {
            const cloudName = 'tuac';
            const uploadPreset = 'club_auto_preset';
            
            const formData = new FormData();
            formData.append('file', file);
            formData.append('upload_preset', uploadPreset);

            const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
                method: 'POST',
                body: formData
            });
            const data = await response.json();
            const imageUrl = data.secure_url;

            if (imageUrl) {
                const range = quill.getSelection(true); 
                const index = range ? range.index : quill.getLength();
                quill.insertEmbed(index, 'image', imageUrl);
                
                statusSpan.textContent = '挿入完了！';
                setTimeout(() => { statusSpan.textContent = ''; }, 3000);
            } else {
                statusSpan.textContent = '失敗しました';
            }

        } catch (error) {
            console.error('Cloudinaryアップロードエラー:', error);
            statusSpan.textContent = 'エラーが発生しました';
        }
        e.target.value = '';
    });

    DOMElements.wikiForm.addEventListener('submit', async e => {
        e.preventDefault();
        const user = auth.currentUser;
        const id = DOMElements.wikiForm.querySelector('#wiki-id').value;
        const targetSelect = DOMElements.wikiForm.querySelector('#wiki-target-vehicle');
        const data = {
            title: DOMElements.wikiForm.querySelector('#wiki-title').value,
            targetVehicleId: targetSelect.value,
            targetVehicleName: targetSelect.value ? targetSelect.selectedOptions[0].textContent : '',
            content: quill.root.innerHTML,
            difficulty: DOMElements.wikiForm.querySelector('#wiki-difficulty').value,
            time: DOMElements.wikiForm.querySelector('#wiki-time').value,
            tags: DOMElements.wikiForm.querySelector('#wiki-tags').value.split(',').map(t => t.trim()).filter(t=>t), // 配列化
            tools: DOMElements.wikiForm.querySelector('#wiki-tools').value,
            parts: DOMElements.wikiForm.querySelector('#wiki-parts').value,
            notices: DOMElements.wikiForm.querySelector('#wiki-notices').value,
            links: DOMElements.wikiForm.querySelector('#wiki-links').value,
            updatedAt: firestore.FieldValue.serverTimestamp(),
            updatedBy: user ? user.displayName : '不明',
            updatedById: user ? user.uid : '不明',
        };
        if (id) {
            await db.collection('wiki').doc(id).update(data);
            showWikiArticle(id, DOMElements); // DOMElements を渡す
        } else {
            data.createdAt = firestore.FieldValue.serverTimestamp();
            data.createdBy = user ? user.displayName : '不明';
            data.createdById = user ? user.uid : '不明';
            await db.collection('wiki').add(data);
            showWikiList(DOMElements); // DOMElements を渡す
        }
        DOMElements.wikiModal.classList.add('hidden');
    });

    // Wikiリストのクリック
    DOMElements.wikiListContainer.addEventListener('click', e => {
        // e.targetから親要素に向かって .wiki-list-item を探す
        const listItem = e.target.closest('.wiki-list-item');
        
        // listItemが見つかった場合のみ処理を実行
        if (listItem) {
            // 見つかった要素の dataset.id を取得して渡す
            showWikiArticle(listItem.dataset.id, DOMElements);
        }
    });

    // 検索ボックスに入力されたときのリアルタイム絞り込み処理
    const searchInput = document.getElementById('wiki-search-input');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const query = e.target.value.toLowerCase().trim();
            // キャッシュからタイトルかタグに一致するものを探す
            const filteredData = wikiDataCache.filter(article => {
                const titleMatch = (article.title || '').toLowerCase().includes(query);
                const tagsMatch = (article.tags || []).some(tag => tag.toLowerCase().includes(query));
                return titleMatch || tagsMatch;
            });
            // 絞り込んだ結果だけを描画
            renderWikiList(DOMElements.wikiListContainer, filteredData);
        });
    }

    // 画像拡大モーダルの要素取得
    const imageModal = document.getElementById('image-modal');
    const imageModalContent = document.getElementById('image-modal-content');
    const imageModalClose = document.querySelector('.image-modal-close');
    let scale = 1;
    let isDragging = false;
    let startX, startY, translateX = 0, translateY = 0;

    // モーダルを閉じる関数
    const closeImageModal = () => {
        imageModal.classList.remove('show');
        scale = 1;
        translateX = 0;
        translateY = 0;
        imageModalContent.style.transform = `translate(0px, 0px) scale(1)`;
    };

    if (imageModalClose) {
        imageModalClose.addEventListener('click', closeImageModal);
    }
    
    if (imageModal) {
        // モーダル背景クリックで閉じる
        imageModal.addEventListener('click', (e) => {
            if (e.target === imageModal) closeImageModal();
        });
        
        // モーダル上のタッチ操作による背面スクロールを完全に無効化
        imageModal.addEventListener('touchmove', (e) => {
            e.preventDefault();
        }, { passive: false });
    }

    // ズームとドラッグ機能の実装
    if (imageModalContent) {
        imageModalContent.addEventListener('wheel', (e) => {
            e.preventDefault();
            scale += e.deltaY * -0.01;
            scale = Math.min(Math.max(1, scale), 5);
            imageModalContent.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
        });

        imageModalContent.addEventListener('mousedown', (e) => {
            if (scale > 1) {
                isDragging = true;
                startX = e.clientX - translateX;
                startY = e.clientY - translateY;
                imageModalContent.style.cursor = 'grabbing';
            }
        });

        window.addEventListener('mouseup', () => {
            isDragging = false;
            imageModalContent.style.cursor = scale > 1 ? 'grab' : 'zoom-in';
        });

        window.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            e.preventDefault();
            translateX = e.clientX - startX;
            translateY = e.clientY - startY;
            imageModalContent.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
        });
        
        // スマホ向けタッチイベント
        let initialPinchDistance = null;
        let initialScale = 1;
        
        imageModalContent.addEventListener('touchstart', (e) => {
            if (e.touches.length === 2) {
                initialPinchDistance = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                initialScale = scale;
            } else if (e.touches.length === 1 && scale > 1) {
                isDragging = true;
                startX = e.touches[0].clientX - translateX;
                startY = e.touches[0].clientY - translateY;
            }
        }, { passive: false });
        
        imageModalContent.addEventListener('touchmove', (e) => {
            if (e.touches.length === 2) {
                e.preventDefault();
                const currentPinchDistance = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                const zoomRatio = currentPinchDistance / initialPinchDistance;
                scale = Math.min(Math.max(1, initialScale * zoomRatio), 5);
                imageModalContent.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
            } else if (e.touches.length === 1 && isDragging) {
                e.preventDefault();
                translateX = e.touches[0].clientX - startX;
                translateY = e.touches[0].clientY - startY;
                imageModalContent.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
            }
        }, { passive: false });
        
        imageModalContent.addEventListener('touchend', (e) => {
            if (e.touches.length < 2) {
                initialPinchDistance = null;
            }
            if (e.touches.length === 0) {
                 isDragging = false;
            }
        });
    }

    // Wiki記事内のクリック（戻る、編集、削除）
    DOMElements.wikiArticleView.addEventListener('click', async e => {
        const id = e.target.dataset.id;
        if (e.target.matches('#back-to-wiki-list')) showWikiList(DOMElements); // DOMElements を渡す
        if (e.target.matches('.edit-button')) {
            const doc = await db.collection('wiki').doc(id).get();
            const article = doc.data();
            const form = DOMElements.wikiForm;
            form.querySelector('#wiki-id').value = doc.id;
            form.querySelector('#wiki-title').value = article.title;
            form.querySelector('#wiki-difficulty').value = article.difficulty || '★☆☆';
            form.querySelector('#wiki-time').value = article.time || '';
            form.querySelector('#wiki-tags').value = (article.tags || []).join(', ');
            form.querySelector('#wiki-tools').value = article.tools || '';
            form.querySelector('#wiki-parts').value = article.parts || '';
            form.querySelector('#wiki-notices').value = article.notices || '';
            form.querySelector('#wiki-links').value = article.links || '';
            await loadVehicleOptions(article.targetVehicleId || '');
            await initQuill();
            quill.root.innerHTML = DOMPurify.sanitize(article.content);
            DOMElements.wikiModal.querySelector('h3').textContent = 'Wikiを編集';
            DOMElements.wikiModal.classList.remove('hidden');
        }
        if (e.target.matches('.share-button')) {
            const title = e.target.dataset.title;
            // 現在のURLを取得（アプリのURL）
            const url = window.location.href; 
            
            // Web Share API が使えるブラウザかチェック
            if (navigator.share) {
                try {
                    await navigator.share({
                        title: 'TUAC Auto Log',
                        text: `自動車部Wiki: ${title}\n`,
                        url: url
                    });
                } catch (err) {
                    console.log('共有がキャンセルされたか、エラーが発生しました:', err);
                }
            } else {
                alert('お使いのブラウザや端末は、この共有機能に対応していません。');
            }
            return;
        }
        if (e.target.matches('.delete-button')) {
            if (confirm('この記事を削除しますか？')) {
                await db.collection('wiki').doc(id).delete();
                showWikiList(DOMElements); // DOMElements を渡す
            }
        }
        // 画像クリックでモーダル表示
        if (e.target.tagName === 'IMG' && e.target.closest('.article-content')) {
            imageModalContent.src = e.target.src;
            imageModal.classList.add('show');
            return;
        }
    });
}

// 登録済みの部車リストから「対象車両」の選択肢を作る
async function loadVehicleOptions(selectedId = '') {
    const select = document.getElementById('wiki-target-vehicle');
    const snapshot = await db.collection('vehicles').orderBy('name').get();
    select.innerHTML = '<option value="">指定なし（全般）</option>';
    snapshot.forEach(doc => {
        const v = doc.data();
        const option = document.createElement('option');
        option.value = doc.id;
        option.textContent = v.nickname || v.name;
        select.appendChild(option);
    });
    select.value = selectedId;
}

// WikiデータをDBから取得してキャッシュし、初期表示する
export async function showWikiList(DOMElements) {
    DOMElements.wikiArticleView.classList.add('hidden');
    DOMElements.wikiListContainer.classList.remove('hidden');
    const searchInput = document.getElementById('wiki-search-input');
    if (searchInput) searchInput.value = '';
    const snapshot = await db.collection('wiki').orderBy('updatedAt', 'desc').get();
    wikiDataCache = [];
    snapshot.forEach(doc => {
        wikiDataCache.push({ id: doc.id, ...doc.data() });
    });
    renderWikiList(DOMElements.wikiListContainer, wikiDataCache);
}

// データ配列をもとにリストを描画する専用関数
function renderWikiList(container, dataArray) {
    container.innerHTML = '';
    
    if (dataArray.length === 0) {
        container.innerHTML = '<p>該当するWiki記事はありません。</p>';
        return;
    }
    
    dataArray.forEach(article => {
        const item = document.createElement('div');
        item.className = 'wiki-list-item';
        item.dataset.id = article.id;
        
        let updateInfo = '更新情報なし';
        if (article.updatedAt) {
            const date = article.updatedAt.toDate(); 
            const dateString = `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
            updateInfo = `( ${dateString} 更新 - ${article.updatedBy || '不明'} )`;
        }
        
        item.innerHTML = `
            <div class="wiki-list-title">${article.title}</div>
            <div class="wiki-list-meta">
                <span class="wiki-difficulty">${getDifficultyLabel(article.difficulty)}</span>
                <span>${article.time || '時間不明'}</span>
                ${article.targetVehicleName ? `<span>${article.targetVehicleName}</span>` : ''}
                <span class="wiki-list-updater">${updateInfo}</span>
            </div>
        `;
        container.appendChild(item);
    });
}

// Wiki記事を個別表示
async function showWikiArticle(id, DOMElements) {
    const doc = await db.collection('wiki').doc(id).get();
    if (!doc.exists) { showWikiList(DOMElements); return; }
    const article = doc.data();
    DOMElements.wikiListContainer.classList.add('hidden');
    DOMElements.wikiArticleView.classList.remove('hidden');
    const tagsHtml = (article.tags || []).map(t => `<span style="background:#eee; padding:2px 5px; border-radius:4px; margin-right:4px; font-size:0.8rem;">#${t}</span>`).join('');
    const toolsHtml = article.tools ? `<div style="white-space: pre-wrap;">${article.tools}</div>` : '<div style="color:#999;">なし</div>';
    const partsHtml = article.parts ? `<div style="white-space: pre-wrap;">${article.parts}</div>` : '<div style="color:#999;">なし</div>';
    const noticesHtml = article.notices ? `<div class="wiki-notice-box" style="margin-top: 1.5rem;"><strong>注意点・コツ</strong><br><div style="white-space: pre-wrap; margin-top: 0.5rem;">${article.notices}</div></div>` : '';

    let linksHtml = '';
    if (article.links) {
        // 「タイトル | URL」の形式を解析して、自動でリンクボタンを作る
        const linkItems = article.links.split('\n').map(line => {
            if (!line.trim()) return '';
            const separatorMatch = line.match(/[,，、|]/);
            if (separatorMatch) {
                // 最初の区切り記号の位置で、タイトルとURLに真っ二つに分ける
                const separatorIndex = line.indexOf(separatorMatch[0]);
                const title = line.substring(0, separatorIndex).trim();
                const url = line.substring(separatorIndex + 1).trim();
                return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="wiki-ref-link">${title}</a>`;
            }
            return `<div style="margin-bottom:0.5rem; white-space: pre-wrap;">${line}</div>`; // URL形式でない場合はそのまま表示
        }).join('');
        linksHtml = `<div class="wiki-section" style="margin-top: 1.5rem;"><h3>参考リンク</h3><div style="display:flex; flex-wrap:wrap; gap:0.5rem;">${linkItems}</div></div>`;
    }
    DOMElements.wikiArticleView.innerHTML = `
        <button id="back-to-wiki-list">＜ 記事一覧に戻る</button>
        <h2>${article.title}</h2>
        <div style="margin-bottom: 1rem; color: #555;">
            <span class="wiki-difficulty">${article.difficulty || '難易度不明'}</span>
            <span>${article.time || '時間不明'}</span>
            ${article.targetVehicleName ? `<span>${article.targetVehicleName}</span>` : ''}
            <div style="margin-top:5px;">${tagsHtml}</div>
        </div>
        
        <div class="wiki-prep-grid">
            <div class="wiki-section">
                <h3>必要工具</h3>
                ${toolsHtml}
            </div>
            <div class="wiki-section">
                <h3>必要部品・油脂類</h3>
                ${partsHtml}
            </div>
        </div>
        
        <div class="article-content ql-editor">${DOMPurify.sanitize(article.content)}</div>
        
        ${noticesHtml}
        ${linksHtml}

        <div class="article-actions">
            <button class="share-button primary-button" style="background-color:var(--success);" data-title="${article.title}">共有</button>
            <button class="edit-button" data-id="${doc.id}">編集</button>
            <button class="delete-button" data-id="${doc.id}">削除</button>
        </div>`;
}
