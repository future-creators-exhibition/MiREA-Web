document.addEventListener("DOMContentLoaded", () => {
    const fileInput = document.getElementById("dream-photo-input");
    const cloudBtn = document.getElementById("btn-cloud-pick");
    const actionBtn = document.getElementById("btn-file-action");
    const avatarSlot = document.getElementById("avatar-slot");
    const previewImg = document.getElementById("avatar-preview-img");

    if (!fileInput) return;

    let selectedDataUrl = "";

    fileInput.addEventListener("change", (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (e) => {
            selectedDataUrl = e.target.result;
            previewImg.src = selectedDataUrl;

            avatarSlot.classList.add("has-image");
            cloudBtn.classList.add("is-selected");

            actionBtn.removeAttribute("for");
            actionBtn.textContent = "この写真で進む";
            actionBtn.classList.add("is-ready");
        };
        reader.readAsDataURL(file);
    });

    actionBtn.addEventListener("click", (event) => {
        if (!selectedDataUrl) return;
        event.preventDefault();

        window.dispatchEvent(
            new CustomEvent("mirea:photoSelected", {
                detail: { imageDataUrl: selectedDataUrl },
            }),
        );
    });
});
