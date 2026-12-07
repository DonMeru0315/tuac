import { db, auth, firestore } from './firebase-init.js';

let wishlistDataCache = [];       // 取得した欲しいものデータを保持する配列
let currentSortKey = 'limit';     // 現在の並び替え方法 (limit / created / price)
let editingWishId = null;         // 編集中のドキュメントID (新規の場合は null)
let isWishlistSetupDone = false;  // 初期化済みフラグ
const wishElements = {};          // 欲しいものリストで使うDOM要素のキャッシュ

// --- ヘルパー ---
const getById = id => document.getElementById(id);
const padZero = num => String(num).padStart(2, '0');
const formatDateString = date => `${date.getFullYear()}-${padZero(date.getMonth() + 1)}-${padZero(date.getDate())}`;
const formatYen = amount => `¥${Number(amount || 0).toLocaleString('ja-JP')}`;
const sanitizeUrl = url => (/^https?:\/\//i.test(url || '') ? url : '');
const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

// 使用するDOM要素を取得して wishElements に保存
function cacheWishElements() {
    wishElements.modal = getById('wish-modal');
    wishElements.form = getById('wish-form');
    wishElements.modalTitle = wishElements.modal.querySelector('h3');
    wishElements.showAddButton = getById('show-add-wish-button');
    wishElements.deleteButton = getById('delete-wish-button');
    wishElements.sortSelect = getById('wish-sort');
    wishElements.totalDisplay = getById('wish-total');
    wishElements.listContainer = getById('wish-list-container');
    wishElements.nameInput = getById('wish-name');
    wishElements.priceInput = getById('wish-price');
    wishElements.limitInput = getById('wish-limit');
    wishElements.partNumberInput = getById('wish-part-number');
    wishElements.linkInput = getById('wish-link');
}

// 欲しいものリストの初期化（初回のみ）
export function setupWishlist() {
    if (isWishlistSetupDone) return;
    isWishlistSetupDone = true;
    cacheWishElements();

    // 新規追加ボタン
    wishElements.showAddButton.addEventListener('click', () => {
        wishElements.form.reset();
        editingWishId = null;
        wishElements.modalTitle.textContent = '欲しいものを追加';
        wishElements.deleteButton.classList.add('hidden');
        wishElements.modal.classList.remove('hidden');
    });

    // 並び替え
    wishElements.sortSelect.addEventListener('change', e => {
        currentSortKey = e.target.value;
        renderWishlist();
    });

    // リストのタップで編集モーダルを開く
    wishElements.listContainer.addEventListener('click', e => {
        if (e.target.closest('a')) return; // リンクのタップでは編集を開かない
        const clickedItem = e.target.closest('.wish-item');
        if (!clickedItem) return;
        const wishData = wishlistDataCache.find(wish => wish.id === clickedItem.dataset.id);
        if (!wishData) return;

        editingWishId = wishData.id;
        wishElements.form.reset();
        wishElements.modalTitle.textContent = '欲しいものを編集';
        wishElements.nameInput.value = wishData.name || '';
        wishElements.priceInput.value = wishData.price ?? '';
        wishElements.limitInput.value = wishData.limit || '';
        wishElements.partNumberInput.value = wishData.partNumber || '';
        wishElements.linkInput.value = wishData.link || '';
        wishElements.deleteButton.classList.remove('hidden');
        wishElements.modal.classList.remove('hidden');
    });

    // 保存
    wishElements.form.addEventListener('submit', async e => {
        e.preventDefault();
        const currentUser = auth.currentUser;
        const wishData = {
            name: wishElements.nameInput.value.trim(),
            price: Number(wishElements.priceInput.value) || 0,
            limit: wishElements.limitInput.value,
            partNumber: wishElements.partNumberInput.value.trim(),
            link: wishElements.linkInput.value.trim(),
            updatedAt: firestore.FieldValue.serverTimestamp(),
            updatedBy: currentUser ? currentUser.displayName : '不明'
        };
        try {
            if (editingWishId) {
                await db.collection('wishlist').doc(editingWishId).update(wishData);
            } else {
                await db.collection('wishlist').add({
                    ...wishData,
                    createdDate: formatDateString(new Date()), // 入力日（自動）
                    createdAt: firestore.FieldValue.serverTimestamp(),
                    createdBy: currentUser ? currentUser.displayName : '不明',
                    createdById: currentUser ? currentUser.uid : '不明'
                });
            }
            wishElements.modal.classList.add('hidden');
            await loadWishlist();
        } catch (err) {
            alert('保存に失敗しました: ' + err.message);
        }
    });

    // 削除
    wishElements.deleteButton.addEventListener('click', async () => {
        if (!editingWishId || !confirm('本当に削除しますか？')) return;
        try {
            await db.collection('wishlist').doc(editingWishId).delete();
            wishElements.modal.classList.add('hidden');
            await loadWishlist();
        } catch (err) {
            alert('削除に失敗しました: ' + err.message);
        }
    });
}

// Firestoreから読み込んで再描画
export async function loadWishlist() {
    try {
        const snapshot = await db.collection('wishlist').get();
        wishlistDataCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        renderWishlist();
    } catch (err) {
        console.error('欲しいものリストの読み込みエラー:', err);
        wishElements.listContainer.innerHTML = '<p>読み込みに失敗しました。</p>';
    }
}

// リストと合計額を描画
function renderWishlist() {
    const todayStr = formatDateString(new Date());
    const getCreatedMillis = wish => wish.createdAt?.toMillis?.() ?? Date.now();
    const sortFunctions = {
        limit: (a, b) => (a.limit || '9999-99-99').localeCompare(b.limit || '9999-99-99'), // 期限が近い順
        created: (a, b) => getCreatedMillis(a) - getCreatedMillis(b),                       // 入力した順
        price: (a, b) => (b.price || 0) - (a.price || 0)                                    // 高い順
    };
    const sortedWishes = [...wishlistDataCache].sort(sortFunctions[currentSortKey]);
    const totalPrice = wishlistDataCache.reduce((sum, wish) => sum + (Number(wish.price) || 0), 0);

    wishElements.totalDisplay.innerHTML = `合計: <strong>${formatYen(totalPrice)}</strong>（${wishlistDataCache.length}件）`;

    if (sortedWishes.length === 0) {
        wishElements.listContainer.innerHTML = '<p>欲しいものはまだ登録されていません。</p>';
        return;
    }
    wishElements.listContainer.innerHTML = sortedWishes.map(wish => {
        const isOverdue = wish.limit && wish.limit < todayStr;
        const linkUrl = sanitizeUrl(wish.link);
        return `<div class="history-item wish-item ${isOverdue ? 'wish-overdue' : ''}" data-id="${escapeHtml(wish.id)}">
            <div class="wish-main">
                <span class="wish-name">${escapeHtml(wish.name)}</span>
                <span class="wish-price">${formatYen(wish.price)}</span>
            </div>
            <div class="wish-meta">
                <span class="wish-limit">リミット: ${escapeHtml(wish.limit || '未設定')}${isOverdue ? '（期限超過）' : ''}</span>
                <span>入力日: ${escapeHtml(wish.createdDate || '-')}</span>
                ${wish.partNumber ? `<span>品番: ${escapeHtml(wish.partNumber)}</span>` : ''}
                ${linkUrl ? `<a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer">リンク</a>` : ''}
            </div>
        </div>`;
    }).join('');
}