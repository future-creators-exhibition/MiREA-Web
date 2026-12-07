document.addEventListener("DOMContentLoaded", () => {
    const fileInput = document.getElementById("dream-photo-input");
    const cloudBtn = document.getElementById("btn-cloud-pick");
    const actionBtn = document.getElementById("btn-file-action");
    const avatarSlot = document.getElementById("avatar-slot");
    const previewImg = document.getElementById("avatar-preview-img");

    let selectedDataUrl = "";

    const openPicker = () => {
        fileInput.click();
    };

    // 真ん中の雲アイコン・下の丸枠をタップで画像選択を開く
    cloudBtn.addEventListener("click", openPicker);
    avatarSlot.addEventListener("click", openPicker);

    // 「ファイルを見る」ボタンは未選択時はピッカー起動、選択後は次のステップへ
    actionBtn.addEventListener("click", () => {
        if (!selectedDataUrl) {
            openPicker();
            return;
        }

        // 次の画面（ステップ2）へ渡すイベント発火
        window.dispatchEvent(
            new CustomEvent("mirea:photoSelected", {
                detail: { imageDataUrl: selectedDataUrl },
            }),
        );
    });

    // 画像が選択されたときの処理
    fileInput.addEventListener("change", (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (e) => {
            selectedDataUrl = e.target.result;
            previewImg.src = selectedDataUrl;

            avatarSlot.classList.add("has-image");
            cloudBtn.classList.add("is-selected");

            // ボタンを次の画面へ進む表示に切り替え
            actionBtn.textContent = "この写真で進む";
            actionBtn.classList.add("is-ready");
        };
        reader.readAsDataURL(file);
    });
});
