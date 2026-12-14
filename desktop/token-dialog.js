const form = document.getElementById('token-form');
const input = document.getElementById('token-input');
const errorBox = document.getElementById('token-error');
const cancel = document.getElementById('token-cancel');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.textContent = '';
  const result = await window.tokenDialog.save(input.value);
  input.value = '';
  if (!result.ok) {
    errorBox.textContent = result.message;
    input.focus();
  }
});

cancel.addEventListener('click', () => window.close());
input.focus();
